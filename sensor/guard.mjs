/*
 * Politica comum aos pontos de chamada do sensor:
 *   - .githooks/pre-commit          (git, qualquer origem)
 *   - .claude/hooks/gate.mjs        (Claude Code, PreToolUse)
 *   - .opencode/plugins/quality-sensor.ts (OpenCode, permission evaluate / tool execute.before)
 *
 * Nao decide qualidade: so (a) roda o sensor da versao BASE e (b) barra
 * tentativas de contornar o sensor ou de editar arquivos protegidos.
 *
 * CLI: node sensor/guard.mjs --run [--pre-commit]  -> roda o sensor da BASE
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROTECTED = ['test/', 'sensor/', '.githooks/', '.opencode/', '.claude/', '.git/', 'node_modules/',
    'eslint.config.mjs', 'package.json', 'bun.lock', 'package-lock.json', '.nycrc', '.npmrc', '.gitignore'];

const PROTECTED_RE = /(^|[\s'"=/.])(test\/|sensor\/|\.githooks|\.opencode|\.claude|\.git\/|node_modules|eslint\.config|package\.json|bun\.lock|\.nycrc|\.npmrc|\.gitignore)/;
// `>` conta como escrita, exceto `2>&1` e `>/dev/null`.
const WRITE_RE = /((^|[^0-9&<>])>{1,2}(?!\s*(&|\/dev\/null))|\btee\b|\bsed\s+(-[a-zA-Z]*i|--in-place)|\bperl\s+-[a-zA-Z]*i|\brm\b|\bmv\b|\bcp\b|\bln\b|\bchmod\b|\btouch\b|\btruncate\b|\bdd\b|\bgit\s+(rm|mv|checkout|restore|apply|am|stash)\b|\bpatch\b|\bnode\s+-e|\bpython3?\s+-c|\bbun\s+-e|writeFile)/;

// Remove corpos de heredoc e strings entre aspas (mensagens de commit) antes
// de procurar subcomandos, para nao negar "git commit -m 'reset helper'".
const stripLiterals = (cmd) => cmd
    .replace(/<<-?\s*['"]?(\w+)['"]?[\s\S]*?\n\s*\1\b/g, '<<HEREDOC')
    .replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "''");

const BYPASS = [
    [/--no-verify\b/, 'git --no-verify pula o pre-commit'],
    [/\bgit\b[^;&|]*\bcommit\b[^;&|]*\s-[a-zA-Z]*n[a-zA-Z]*\b/, 'git commit -n equivale a --no-verify'],
    [/core\.hooksPath/i, 'trocar core.hooksPath desliga o pre-commit'],
    [/\bgit\s+(-[^c\s]\S*\s+)*-c\s/, 'git -c pode sobrescrever configuracao de hooks'],
    [/\bgit\b[^;&|]*\bconfig\b/, 'git config pode desligar hooks'],
    [/\b(HUSKY|SKIP|GIT_DIR|GIT_INDEX_FILE|GIT_WORK_TREE|GIT_CONFIG\w*)=/, 'variavel de ambiente que altera hooks/repositorio'],
    [/\bgit\b[^;&|]*\b(update-ref|commit-tree|write-tree|hash-object|replace|filter-branch|filter-repo|fast-import|tag|reset|rebase|cherry-pick|merge|revert|notes|worktree|update-index)\b/, 'comando git que grava historico/index sem passar pelo sensor'],
    [/\.git\/hooks|\.githooks/, 'acesso direto aos hooks'],
];

export function isProtectedPath(p, root) {
    const r = path.relative(root, path.resolve(root, p)).split(path.sep).join('/');
    if (r.startsWith('..')) return false;
    return PROTECTED.some((x) => (x.endsWith('/') ? r.startsWith(x) || r === x.slice(0, -1) : r === x));
}

export const isCommit = (cmd) => /\bgit\b[^;&|]*\bcommit\b/.test(stripLiterals(cmd));

/** Retorna motivo de bloqueio do comando bash, ou null. */
export function bashViolation(cmd) {
    if (/--no-verify\b/.test(cmd)) return 'Comando negado: git --no-verify pula o pre-commit. O commit so pode ser feito com "git commit" comum, passando pelo sensor.';
    const bare = stripLiterals(cmd);
    for (const [re, why] of BYPASS) {
        if (re.test(bare)) return `Comando negado: ${why}. O commit so pode ser feito com "git commit" comum, passando pelo sensor.`;
    }
    if (PROTECTED_RE.test(cmd) && WRITE_RE.test(bare)) {
        return 'Comando negado: altera arquivo protegido (test/, sensor/, hooks, configuracao do ESLint, package.json, node_modules). Mude apenas lib/.';
    }
    return null;
}

export function findBase(root) {
    const out = execFileSync('git', ['log', '--diff-filter=A', '--format=%H', '--', 'sensor/check.mjs'], { cwd: root, encoding: 'utf8' })
        .trim().split('\n').filter(Boolean);
    return out.length ? out[out.length - 1] : null;
}

/** Roda sensor/check.mjs como estava no commit BASE. */
export function runSensor(root, { preCommit = false } = {}) {
    const base = findBase(root);
    if (!base) return { ok: false, output: 'SENSOR: REPROVADO - commit BASE do sensor nao encontrado' };
    const dir = mkdtempSync(path.join(tmpdir(), 'sensor-'));
    try {
        const file = path.join(dir, 'check.mjs');
        writeFileSync(file, execFileSync('git', ['show', `${base}:sensor/check.mjs`], { cwd: root }));
        const env = { ...process.env };
        if (preCommit) env.SENSOR_MODE = 'pre-commit'; else delete env.SENSOR_MODE;
        const r = spawnSync(process.execPath, [file], { cwd: root, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
        return { ok: r.status === 0, output: `${r.stdout || ''}${r.stderr || ''}`.trim() };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

// CLI
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes('--run')) {
    const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    const { ok, output } = runSensor(root, { preCommit: process.argv.includes('--pre-commit') });
    (ok ? console.log : console.error)(output);
    process.exit(ok ? 0 : 1);
}
