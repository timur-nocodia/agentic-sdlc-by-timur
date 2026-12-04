// Мульти-харнесс экспорт: из единого источника ролей (template/.claude/agents/*.md)
// генерирует нативные конфигурации для OpenAI Codex CLI, Gemini CLI / Antigravity и Cursor.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const SUPPORTED_HARNESSES = ["codex", "gemini", "cursor"];

/** Парсит YAML frontmatter и тело агента из Markdown-файла роли. */
export function parseAgentFile(markdown) {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(markdown);
  if (!match) return { meta: {}, body: markdown.trim() };
  const meta = {};
  let currentArrayKey = null;
  for (const line of match[1].split("\n")) {
    const item = /^\s*-\s+(.+)$/.exec(line);
    if (item && currentArrayKey) {
      meta[currentArrayKey].push(item[1].trim());
      continue;
    }
    const kv = /^([\w-]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const [, key, rawVal] = kv;
    const val = rawVal.trim();
    if (val === "") {
      meta[key] = [];
      currentArrayKey = key;
    } else {
      meta[key] = val;
      currentArrayKey = null;
    }
  }
  return { meta, body: match[2].trim() };
}

/** Загружает все роли из папки агентов (.claude/agents). */
export function loadAgentRoles(agentsDir) {
  return readdirSync(agentsDir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => {
      const parsed = parseAgentFile(readFileSync(join(agentsDir, f), "utf8"));
      return {
        file: f,
        name: parsed.meta.name ?? f.replace(/\.md$/, ""),
        description: parsed.meta.description ?? "",
        disallowedTools: parsed.meta.disallowedTools ?? "",
        skills: Array.isArray(parsed.meta.skills) ? parsed.meta.skills : [],
        body: parsed.body,
      };
    });
}

function renderCodex(roles) {
  const sections = roles.map(
    (r) =>
      `## Роль: \`${r.name}\`\n\n` +
      `> ${r.description}\n\n` +
      (r.disallowedTools ? `**Запрещённые инструменты:** \`${r.disallowedTools}\`\n\n` : "") +
      (r.skills.length > 0 ? `**Обязательные навыки:** ${r.skills.map((s) => `\`${s}\``).join(", ")}\n\n` : "") +
      `${r.body}\n`,
  );
  return (
    `# Роли Agentic SDLC для OpenAI Codex\n\n` +
    `Сгенерировано \`agentic-sdlc export-agents\` из единого источника ролей (\`.claude/agents/\`).\n` +
    `При запуске через Codex используй разделение ролей: сначала \`test-author\`, затем \`implementer\`, затем независимый \`test-auditor\`.\n\n` +
    sections.join("\n---\n\n")
  );
}

function renderGeminiAgent(role) {
  const readOnly = role.name === "test-auditor";
  const frontmatter = [
    "---",
    `name: ${role.name}`,
    `description: ${role.description}`,
    `mode: ${readOnly ? "read-only" : "write"}`,
    ...(role.skills.length > 0 ? ["skills:", ...role.skills.map((s) => `  - ${s}`)] : []),
    "---",
  ].join("\n");
  return `${frontmatter}\n\n${role.body}\n`;
}

function renderCursorRule(role) {
  const frontmatter = [
    "---",
    `description: "Agentic SDLC role (${role.name}): ${role.description.replaceAll('"', '\\"')}"`,
    "alwaysApply: false",
    "---",
  ].join("\n");
  return `${frontmatter}\n\n# Role: ${role.name}\n\n${role.body}\n`;
}

/**
 * Экспортирует роли конвейера под выбранные агентские среды (codex, gemini, cursor).
 * Возвращает список созданных относительных путей.
 */
export function exportHarnesses({ agentsDir, repoDir, targets = SUPPORTED_HARNESSES }) {
  const normalized = targets.includes("all") ? SUPPORTED_HARNESSES : targets.map((t) => t.toLowerCase());
  for (const t of normalized) {
    if (!SUPPORTED_HARNESSES.includes(t)) {
      throw new Error(`Неизвестная среда «${t}». Доступно: ${SUPPORTED_HARNESSES.join(", ")}, all`);
    }
  }
  const roles = loadAgentRoles(agentsDir);
  const written = [];

  const write = (rel, content) => {
    const dest = join(repoDir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, content);
    written.push(rel);
  };

  if (normalized.includes("codex")) {
    write(".codex/agents.md", renderCodex(roles));
  }
  if (normalized.includes("gemini")) {
    for (const r of roles) write(`.gemini/agents/${r.name}.md`, renderGeminiAgent(r));
  }
  if (normalized.includes("cursor")) {
    for (const r of roles) write(`.cursor/rules/agentic-sdlc-${r.name}.mdc`, renderCursorRule(r));
  }

  return written;
}
