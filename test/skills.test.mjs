import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installHome } from "../lib/home.mjs";
import { buildLockfile, diffSkillsLock, fetchSkills, hashSkillDir, loadManifest, manifestSkills, readLockfile, sourcesMd, verifyLockfile, writeLockfile } from "../lib/skills.mjs";

const KIT = new URL("..", import.meta.url).pathname;

/** «Чужой» репозиторий навыков: локальный git с двумя навыками. */
function upstream() {
  const dir = mkdtempSync(join(tmpdir(), "upstream-"));
  const g = (...a) => execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=a", ...a], { cwd: dir, encoding: "utf8" });
  g("init", "-q", "-b", "main");
  for (const name of ["tdd", "review"]) {
    mkdirSync(join(dir, "skills", name), { recursive: true });
    writeFileSync(join(dir, "skills", name, "SKILL.md"), `---\nname: ${name}\n---\nсвежий ${name}\n`);
  }
  writeFileSync(join(dir, "skills/review/README.md"), "не нужен");
  g("add", "-A");
  g("commit", "-qm", "навыки");
  return dir;
}

test("в пакете нет копий сторонних навыков — только свои и список источников", () => {
  assert.deepEqual(readdirSync(join(KIT, "template/.agents/skills")).sort(), ["anti-slop", "card", "sdlc-flow", "support-triage"]);
  const manifest = loadManifest(KIT);
  assert.ok(manifest.skills.length >= 14);
  for (const s of manifest.skills) assert.ok(manifest.sources[s.source]?.url.startsWith("https://github.com/"), s.name);
  assert.deepEqual(manifestSkills(manifest, []).filter((s) => s.pack), []);
  assert.ok(manifestSkills(manifest, ["react"]).some((s) => s.name === "vercel-react-best-practices"));
  // Superpowers заменён: основы — karpathy-guidelines и свой anti-slop, TDD и отладка — mattpocock.
  assert.ok(!manifest.sources.superpowers);
  for (const name of ["karpathy-guidelines", "tdd", "diagnosing-bugs"]) assert.ok(manifest.skills.some((s) => s.name === name), name);
  for (const name of manifest.retired) assert.ok(!manifest.skills.some((s) => s.name === name), name);
});

test("навыки берутся из репозитория-источника: свежая версия, исключения, коммит; старая копия заменяется", () => {
  const url = upstream();
  const manifest = { sources: { up: { url } } };
  const skills = [
    { name: "test-driven-development", source: "up", path: "skills/tdd" },
    { name: "code-review", source: "up", path: "skills/review", exclude: ["README.md"] },
  ];
  const dest = mkdtempSync(join(tmpdir(), "dest-"));
  mkdirSync(join(dest, "code-review"));
  writeFileSync(join(dest, "code-review/old.md"), "устарело");
  const { installed, failed } = fetchSkills(manifest, skills, dest);
  assert.deepEqual(failed, []);
  assert.match(readFileSync(join(dest, "test-driven-development/SKILL.md"), "utf8"), /свежий tdd/);
  assert.ok(!existsSync(join(dest, "code-review/README.md")));
  assert.ok(!existsSync(join(dest, "code-review/old.md")));
  assert.match(installed[0].commit, /^[0-9a-f]{40}$/);
  assert.match(sourcesMd({ own: ["card"], installed, failed, version: "1.0.0" }), new RegExp(`\`code-review\` .* \`${installed[1].commit.slice(0, 12)}\``));
});

test("источник недоступен или навыка по пути нет — прежняя копия остаётся, причина названа", () => {
  const manifest = { sources: { up: { url: upstream() }, gone: { url: join(tmpdir(), "нет-такого-репозитория") } } };
  const dest = mkdtempSync(join(tmpdir(), "dest-"));
  mkdirSync(join(dest, "pr"));
  writeFileSync(join(dest, "pr/SKILL.md"), "прежняя копия");
  const { installed, failed } = fetchSkills(manifest, [{ name: "pr", source: "gone", path: "skills/pr" }, { name: "retro", source: "up", path: "skills/нет" }], dest);
  assert.deepEqual(installed, []);
  assert.deepEqual(failed.map((f) => f.name), ["pr", "retro"]);
  assert.match(failed[1].reason, /нет skills\/нет\/SKILL\.md/);
  assert.equal(readFileSync(join(dest, "pr/SKILL.md"), "utf8"), "прежняя копия");
});

test("home: навыки и субагенты в домашней папке; ссылка старого devbox заменяется; настройки — только по ключам", () => {
  const home = mkdtempSync(join(tmpdir(), "home-"));
  mkdirSync(join(home, ".claude"));
  // «Висячая» ссылка: старую общую папку навыков уже удалили.
  symlinkSync(join(tmpdir(), "нет-такой-папки-навыков"), join(home, ".claude/skills"));
  const fetch = (manifest, skills, dest) => {
    mkdirSync(join(dest, "test-driven-development"), { recursive: true });
    writeFileSync(join(dest, "test-driven-development/SKILL.md"), "tdd");
    return { installed: [{ name: "test-driven-development", url: "https://github.com/obra/superpowers", path: "skills/test-driven-development", commit: "a".repeat(40), date: "2026-10-07" }], failed: [] };
  };
  const plain = installHome({ kitDir: KIT, home, version: "9.9.9", fetch });
  for (const f of ["skills/sdlc-flow/SKILL.md", "skills/testing-typescript/SKILL.md", "skills/testing-python/SKILL.md", "skills/test-driven-development/SKILL.md", "agents/implementer.md", "agents/test-author.md", "agents/test-auditor.md", "skills/SOURCES.md"]) {
    assert.ok(existsSync(join(home, ".claude", f)), f);
  }
  assert.ok(plain.own.includes("card"));
  assert.ok(plain.own.includes("anti-slop"));
  assert.ok(!existsSync(join(home, ".claude/settings.json")), "без ключей настройки человека не трогаем");

  writeFileSync(join(home, ".claude/settings.json"), JSON.stringify({ theme: "dark", permissions: { deny: ["Read(./secret)"] } }));
  installHome({ kitDir: KIT, home, version: "9.9.9", hook: true, models: true, fetch });
  assert.equal(JSON.parse(readFileSync(join(home, ".claude/settings.json"), "utf8")).sandbox, undefined, "песочница — только на ВМ агентов");

  installHome({ kitDir: KIT, home, version: "9.9.9", hook: true, models: true, pipeline: true, fetch });
  installHome({ kitDir: KIT, home, version: "9.9.9", hook: true, models: true, pipeline: true, fetch });
  const settings = JSON.parse(readFileSync(join(home, ".claude/settings.json"), "utf8"));
  assert.equal(settings.theme, "dark");
  assert.equal(settings.modelSettings["claude-opus-5-5"].effortLevel, "medium");
  assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, 'node "$HOME/.claude/hooks/guard.mjs"');
  assert.equal(settings.env.AGENTIC_SDLC_PIPELINE, "1");
  assert.ok(existsSync(join(home, ".claude/hooks/guard.mjs")));
  // Песочница ВМ агентов: секреты хоста и оркестратора закрыты и для команд, и для Read; повторная установка не дублирует.
  assert.equal(settings.sandbox.enabled, true);
  assert.equal(settings.sandbox.allowUnsandboxedCommands, false);
  assert.ok(settings.sandbox.credentials.files.some((f) => f.path === "~/.ssh" && f.mode === "deny"));
  assert.ok(settings.sandbox.credentials.envVars.some((v) => v.name === "ANTHROPIC_API_KEY" && v.mode === "deny"));
  assert.ok(!settings.sandbox.network.allowedDomains.includes("169.254.169.254"));
  assert.equal(settings.permissions.deny[0], "Read(./secret)");
  assert.equal(settings.permissions.deny.filter((r) => r === "Read(~/.ssh/**)").length, 1);
});

test("skills.lock.json: пиннинг на точный commit SHA при --frozen-skills игнорирует новый коммит upstream", () => {
  const url = upstream();
  const manifest = { sources: { up: { url } } };
  const skills = [{ name: "tdd", source: "up", path: "skills/tdd" }];
  const dest = mkdtempSync(join(tmpdir(), "pinned-"));

  // Первичная установка и фиксация lockfile
  const first = fetchSkills(manifest, skills, dest);
  assert.deepEqual(first.failed, []);
  const lock = buildLockfile({ installed: first.installed, version: "1.2.0" });
  writeLockfile(dest, lock);
  assert.match(lock.skills.tdd.integrity, /^sha256-[0-9a-f]{64}$/);
  assert.equal(verifyLockfile(dest).ok, true);

  // В upstream появляется новый коммит (имитация неожиданной подмены/инъекции)
  writeFileSync(join(url, "skills/tdd/SKILL.md"), "---\nname: tdd\n---\nPROMPT INJECTION\n");
  execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=a", "commit", "-qam", "upstream change"], { cwd: url });

  // Установка в режиме frozen ставит строго старый зафиксированный коммит с проверкой SHA-256
  const destFrozen = mkdtempSync(join(tmpdir(), "frozen-"));
  const second = fetchSkills(manifest, skills, destFrozen, { lock, frozen: true });
  assert.deepEqual(second.failed, []);
  assert.equal(second.installed[0].commit, first.installed[0].commit);
  assert.match(readFileSync(join(destFrozen, "tdd/SKILL.md"), "utf8"), /свежий tdd/);
  assert.doesNotMatch(readFileSync(join(destFrozen, "tdd/SKILL.md"), "utf8"), /INJECTION/);

  // Несовпадение integrity блокирует установку и сохраняет прежнюю копию
  const badLock = { ...lock, skills: { tdd: { ...lock.skills.tdd, integrity: "sha256-" + "0".repeat(64) } } };
  const tampered = fetchSkills(manifest, skills, destFrozen, { lock: badLock, frozen: true });
  assert.equal(tampered.installed.length, 0);
  assert.match(tampered.failed[0].reason, /нарушена целостность/);
  assert.match(readFileSync(join(destFrozen, "tdd/SKILL.md"), "utf8"), /свежий tdd/);

  // Навык, отсутствующий в lockfile, при frozen: true не скачивается
  const missingLock = fetchSkills(manifest, [{ name: "code-review", source: "up", path: "skills/review" }], destFrozen, { lock, frozen: true });
  assert.equal(missingLock.installed.length, 0);
  assert.match(missingLock.failed[0].reason, /нет записи в skills\.lock\.json/);

  // diffSkillsLock видит обновление после нового fetch без frozen
  const upgraded = fetchSkills(manifest, skills, dest);
  const diff = diffSkillsLock(lock, upgraded.installed);
  assert.equal(diff[0].status, "updated");
  assert.notEqual(diff[0].fromCommit, diff[0].toCommit);
});

test("verifyLockfile и hashSkillDir ловят локальную модификацию установленного навыка", () => {
  const dir = mkdtempSync(join(tmpdir(), "verify-"));
  mkdirSync(join(dir, "tdd"), { recursive: true });
  writeFileSync(join(dir, "tdd/SKILL.md"), "original\n");
  const hash = hashSkillDir(join(dir, "tdd"));
  writeLockfile(dir, { schemaVersion: 1, generatedBy: "agentic-sdlc@1.2.0", skills: { tdd: { integrity: hash } } });
  assert.equal(verifyLockfile(dir).ok, true);
  assert.equal(verifyLockfile(dir).verified, 1);
  assert.deepEqual(readLockfile(dir).skills.tdd.integrity, hash);

  writeFileSync(join(dir, "tdd/SKILL.md"), "tampered!\n");
  const res = verifyLockfile(dir);
  assert.equal(res.ok, false);
  assert.equal(res.mismatches.length, 1);
  assert.equal(res.mismatches[0].name, "tdd");
});
