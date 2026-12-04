// Подстановка {{ИМЁН}} в шаблоны. Выражения GitHub Actions ${{ … }} не трогаются.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const PLACEHOLDER = /(?<!\$)\{\{([A-Z_]+)\}\}/g;

export function render(text, vars) {
  return text.replace(PLACEHOLDER, (_, name) => {
    if (!(name in vars)) throw new Error(`В шаблоне нет значения для {{${name}}}`);
    return vars[name];
  });
}

/** Все файлы шаблона: путь в репозитории → путь в template/. «.tmpl» отбрасывается. */
export function templateFiles(templateDir) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push({ src: p, dest: relative(templateDir, p).replace(/\.tmpl$/, "") });
    }
  };
  walk(templateDir);
  return out;
}

/** Пишет шаблон в репозиторий. Текстовые файлы — с подстановкой, навыки копируются как есть. */
export function writeTemplate(templateDir, repoDir, vars, { skip = [] } = {}) {
  const written = [];
  for (const { src, dest } of templateFiles(templateDir)) {
    if (skip.includes(dest)) continue;
    const target = join(repoDir, dest);
    mkdirSync(dirname(target), { recursive: true });
    if (dest.startsWith(".agents/skills/")) cpSync(src, target);
    else writeFileSync(target, render(readFileSync(src, "utf8"), vars));
    written.push(dest);
  }
  return written;
}

/** Файлы конвейера, которые уже есть в репозитории: мастер их не перезаписывает без --force. */
export function conflicts(templateDir, repoDir, { skip = [] } = {}) {
  const generated = [".github/workflows/ci.yml", ".github/CODEOWNERS"];
  return [...templateFiles(templateDir).map((f) => f.dest), ...generated]
    .filter((d) => !skip.includes(d) && !d.startsWith(".agents/skills/") && d !== "ruleset-main.json" && existsSync(join(repoDir, d)));
}
