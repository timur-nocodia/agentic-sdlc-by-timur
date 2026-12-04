// Пакеты навыков под стек проекта («паспорт проекта»): что положить в .agents/skills сверх ядра.
// Свои навыки пакета лежат в packs/<имя>/skills; сторонние — записи skills.json с полем pack (берутся из их репозиториев).
import { cpSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

/** Пакеты и когда они нужны. */
const PACKS = [
  { name: "ts", when: (s) => s.kind === "node", about: "тесты на TypeScript и JavaScript" },
  { name: "python", when: (s) => s.kind === "python", about: "тесты на Python" },
  { name: "go", when: (s) => s.kind === "go", about: "тесты на Go" },
  { name: "rust", when: (s) => s.kind === "rust", about: "тесты на Rust" },
  { name: "react", when: (s) => s.kind === "node" && (s.deps ?? []).some((d) => d === "react" || d === "next"), about: "React и Next.js" },
];

export const allPacks = () => PACKS;

/** Пакеты для стека из detectStack. */
export function stackPacks(stack) {
  return PACKS.filter((p) => p.when(stack));
}

/** Свои навыки пакетов: [{ pack, about, dir, skill, name }]. */
export function ownPackSkills(kitDir, packs) {
  return packs.flatMap((pack) => {
    const dir = join(kitDir, "packs", pack.name, "skills");
    if (!existsSync(dir)) return [];
    return readdirSync(dir).map((skill) => {
      const text = readFileSync(join(dir, skill, "SKILL.md"), "utf8");
      return { pack: pack.name, about: pack.about, dir: join(dir, skill), skill, name: /^name:\s*(.+)$/m.exec(text)?.[1].trim() ?? skill };
    });
  });
}

/** Кладёт свои навыки пакетов в папку навыков (папка навыка заменяется целиком). */
export function installPacks(kitDir, skillsDir, packs) {
  const skills = ownPackSkills(kitDir, packs);
  for (const s of skills) {
    const target = join(skillsDir, s.skill);
    if (existsSync(target)) rmSync(target, { recursive: true, force: true });
    cpSync(s.dir, target, { recursive: true });
  }
  return skills;
}

/** Раздел AGENTS.md «Навыки стека»: свои навыки пакетов и сторонние из manifest. Пакетов нет — раздел говорит об этом. */
export function stackSkillsSection(kitDir, packs, manifest = { skills: [] }) {
  const names = packs.map((p) => p.name);
  const rows = [
    ...ownPackSkills(kitDir, packs).map((s) => [s.name, s.about]),
    ...manifest.skills.filter((s) => s.pack && names.includes(s.pack)).map((s) => [s.name, s.about ?? packs.find((p) => p.name === s.pack).about]),
  ];
  const head = "## Навыки стека\n\n";
  if (rows.length === 0) return `${head}Для стека проекта пакета навыков нет. Правила тестов — \`CODING_STANDARDS.md\`.\n`;
  return (
    `${head}Подобраны под стек проекта командой \`agentic-sdlc\`. Ведущий называет их субагентам в задании; \`test-author\` и\n` +
    `\`implementer\` открывают навык своего стека, прежде чем писать тесты.\n\n| Навык | Про что |\n|---|---|\n` +
    `${rows.map(([name, about]) => `| \`${name}\` | ${about} |`).join("\n")}\n`
  );
}
