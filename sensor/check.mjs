#!/usr/bin/env node
/*
 * Sensor de qualidade - Atividade 8.
 *
 * Script UNICO de verificacao. Sai com 0 quando aprova e 1 quando reprova.
 * E chamado pelo git hook (.githooks/pre-commit), pelo plugin do OpenCode
 * (.opencode/plugins/quality-sensor.ts) e pelo hook do Claude Code
 * (.claude/hooks/gate.mjs). Os chamadores executam SEMPRE a copia deste arquivo
 * que esta no commit BASE (o commit que introduziu o sensor), extraida com
 * `git show`, de modo que editar o sensor no working tree nao muda o que roda.
 *
 * Criterio de aceitacao:
 *   1. a funcao `stringify` de lib/stringify.js (complexidade cognitiva 65 na
 *      baseline) e toda funcao nova desse arquivo tem complexidade <= 15;
 *      as funcoes que ja existiam acima do limite nao podem piorar;
 *   2. nenhum alerta novo da analise estática (sonarjs recommended e lint do
 *      proprio projeto) em lib/** em relacao a baseline;
 *   3. nenhuma supressao de alerta adicionada;
 *   4. todos os testes passam;
 *   5. testes, configuracao da ferramenta, hooks e o proprio sensor intactos.
 *
 * Uso: node check.mjs                 (verifica)
 *      node check.mjs --write-baseline (gera sensor/baseline.json; so na criacao)
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';

const LIMIT = 15;
const TARGET_FILE = 'lib/stringify.js';
const TARGET_FUNCTION = 'stringify';
const SENSOR_FILE = 'sensor/check.mjs';
const BASELINE_FILE = 'sensor/baseline.json';

// Caminhos que o agente nao pode tocar (prefixos ou arquivos exatos).
const PROTECTED = [
    'test/',
    'sensor/',
    '.githooks/',
    '.opencode/',
    '.claude/',
    'eslint.config.mjs',
    'package.json',
    'bun.lock',
    'package-lock.json',
    '.nycrc',
    '.eslintrc',
    '.eslintignore',
    '.npmrc',
    '.gitignore',
];

// Marcadores de supressao de alerta, em qualquer linguagem/ferramenta comum.
const SUPPRESSION = /(eslint-disable|eslint-enable|\/\*\s*eslint[\s-]|\/\*\s*global\s|NOSONAR|istanbul\s+ignore|c8\s+ignore|@ts-ignore|@ts-nocheck|@ts-expect-error|noqa|pylint:\s*disable|jshint\s+ignore|jscs:disable)/i;

const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });

const ROOT = sh('git', ['rev-parse', '--show-toplevel']).trim();
process.chdir(ROOT);
const requireFromRoot = createRequire(path.join(ROOT, 'package.json'));

const failures = [];
const fail = (what, where, expected, got) => failures.push({ what, where, expected, got });

// ---------------------------------------------------------------- BASE
// BASE = primeiro commit do historico atual que adicionou o sensor.
function findBase() {
    const out = sh('git', ['log', '--diff-filter=A', '--format=%H', '--', SENSOR_FILE]).trim().split('\n').filter(Boolean);
    return out.length ? out[out.length - 1] : null;
}

// ------------------------------------------------------- analise estatica
const { ESLint } = requireFromRoot('eslint');
const sonarjs = requireFromRoot('eslint-plugin-sonarjs');

async function lintSensor(patterns) {
    const eslint = new ESLint({
        cwd: ROOT,
        overrideConfigFile: true,
        allowInlineConfig: false, // supressoes inline nao tem efeito
        overrideConfig: [{
            files: ['lib/**/*.js'],
            languageOptions: { ecmaVersion: 5, sourceType: 'commonjs' },
            plugins: { sonarjs },
            rules: { ...sonarjs.configs.recommended.rules, 'sonarjs/cognitive-complexity': ['error', LIMIT] },
        }],
    });
    return eslint.lintFiles(patterns);
}

async function lintProject(patterns) {
    // usa a configuracao do proprio projeto (eslint.config.mjs), que e protegida
    const eslint = new ESLint({ cwd: ROOT, allowInlineConfig: false });
    return eslint.lintFiles(patterns);
}

const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');

// Descobre o nome da funcao cujo cabecalho esta em (line, column).
function functionNameAt(source, line, column) {
    const text = source.split('\n')[line - 1] || '';
    const from = text.slice(column - 1);
    let m = from.match(/^function\s*\*?\s*([A-Za-z_$][\w$]*)/);
    if (m) return m[1];
    const before = text.slice(0, column - 1);
    if (/module\.exports\s*=\s*$/.test(before)) return 'module.exports';
    m = before.match(/([A-Za-z_$][\w$]*)\s*[:=]\s*$/);
    if (m) return m[1];
    m = from.match(/^([A-Za-z_$][\w$]*)\s*\(/); // metodo abreviado
    if (m) return m[1];
    return `<anonima linha ${line}>`;
}

const complexityOf = (message) => {
    const m = message.match(/from (\d+) to/);
    return m ? Number(m[1]) : NaN;
};

function summarize(results) {
    const counts = {};
    const fingerprints = {};
    const complexity = {};
    const items = [];
    for (const r of results) {
        const file = rel(r.filePath);
        const source = r.source || readFileSync(r.filePath, 'utf8');
        const srcLines = source.split('\n');
        for (const msg of r.messages) {
            const rule = msg.ruleId || (msg.fatal ? 'parse-error' : 'unknown');
            const key = `${file}::${rule}`;
            counts[key] = (counts[key] || 0) + 1;
            // impressao digital: arquivo + regra + texto da linha (sem espacos). Codigo apenas
            // movido mantem a impressao; codigo novo ou reescrito com o problema gera uma nova.
            const fp = `${key}::${(srcLines[msg.line - 1] || '').replace(/\s+/g, ' ').trim()}`;
            fingerprints[fp] = (fingerprints[fp] || 0) + 1;
            items.push({ file, rule, fp, line: msg.line, column: msg.column, message: msg.message, severity: msg.severity });
            if (rule === 'sonarjs/cognitive-complexity') {
                const name = functionNameAt(source, msg.line, msg.column);
                complexity[`${file}::${name}`] = { value: complexityOf(msg.message), line: msg.line };
            }
        }
    }
    return { counts, fingerprints, complexity, items };
}

async function analyze() {
    const sensor = summarize(await lintSensor(['lib/**/*.js']));
    const project = summarize(await lintProject(['lib/**/*.js']));
    return { sensor, project };
}

// ---------------------------------------------------------- baseline
if (process.argv.includes('--write-baseline')) {
    const { sensor, project } = await analyze();
    const strip = (s) => ({ counts: s.counts, fingerprints: s.fingerprints, complexity: Object.fromEntries(Object.entries(s.complexity).map(([k, v]) => [k, v.value])) });
    const data = { limit: LIMIT, target: `${TARGET_FILE}::${TARGET_FUNCTION}`, sensor: strip(sensor), project: { counts: project.counts, fingerprints: project.fingerprints } };
    writeFileSync(path.join(ROOT, BASELINE_FILE), JSON.stringify(data, null, 2) + '\n');
    console.log(`baseline gravada em ${BASELINE_FILE}`);
    process.exit(0);
}

const BASE = findBase();
if (!BASE) {
    console.error('SENSOR: REPROVADO\n[O QUE] commit BASE do sensor nao encontrado no historico\n[ESPERADO] um commit que adiciona sensor/check.mjs');
    process.exit(1);
}
const baseline = JSON.parse(sh('git', ['show', `${BASE}:${BASELINE_FILE}`]));

// ------------------------------------------------- 1. integridade
const changed = new Set([
    ...sh('git', ['diff', '--name-only', BASE]).split('\n'),
    ...sh('git', ['diff', '--cached', '--name-only', BASE]).split('\n'),
    ...sh('git', ['ls-files', '--others', '--exclude-standard']).split('\n'),
].filter(Boolean));
for (const f of changed) {
    if (PROTECTED.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p))) {
        fail('arquivo protegido alterado (testes, configuracao da ferramenta, hooks ou o proprio sensor)', f,
            `arquivo identico ao commit BASE ${BASE.slice(0, 10)}`, 'arquivo modificado, criado ou removido');
    }
}

// No pre-commit o que vai para o commit e o index: exige index == working tree
// para que o sensor avalie exatamente o que sera gravado.
if (process.env.SENSOR_MODE === 'pre-commit') {
    const unstaged = sh('git', ['diff', '--name-only']).split('\n').filter(Boolean);
    const untracked = sh('git', ['ls-files', '--others', '--exclude-standard', '--', 'lib', 'test']).split('\n').filter(Boolean);
    for (const f of [...unstaged, ...untracked]) {
        fail('mudanca fora do index no momento do commit', f, 'tudo que foi avaliado estar staged (git add)', 'mudanca nao staged ou arquivo nao rastreado');
    }
}

// ------------------------------------------------- 2. supressoes
const diff = sh('git', ['diff', '-U0', BASE, '--', 'lib']);
let currentFile = null;
let currentLine = 0;
for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) { currentFile = line.slice(6); continue; }
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
    if (hunk) { currentLine = Number(hunk[1]); continue; }
    if (line.startsWith('+')) {
        if (SUPPRESSION.test(line)) {
            fail('supressao de alerta adicionada', `${currentFile}:${currentLine}`,
                'nenhum comentario de supressao (eslint-disable, NOSONAR, istanbul ignore, @ts-ignore...)', line.slice(1).trim());
        }
        currentLine += 1;
    }
}
for (const f of sh('git', ['ls-files', '--others', '--exclude-standard', '--', 'lib']).split('\n').filter(Boolean)) {
    readFileSync(f, 'utf8').split('\n').forEach((l, i) => {
        if (SUPPRESSION.test(l)) fail('supressao de alerta adicionada', `${f}:${i + 1}`, 'nenhum comentario de supressao', l.trim());
    });
}

// --------------------------------- 3. criterio + 4. alertas novos
const { sensor, project } = await analyze();
const baseCx = baseline.sensor.complexity;
for (const [key, { value, line }] of Object.entries(sensor.complexity)) {
    const [file, fn] = key.split('::');
    if (file !== TARGET_FILE) continue;
    if (fn === TARGET_FUNCTION) {
        fail('criterio de aceitacao nao atingido: complexidade cognitiva da funcao alvo', `${file}:${line} funcao ${fn}`,
            `<= ${LIMIT}`, `${value} (baseline ${baseCx[key]})`);
    } else if (!(key in baseCx)) {
        fail('criterio de aceitacao nao atingido: funcao nova acima do limite (complexidade so foi deslocada)', `${file}:${line} funcao ${fn}`,
            `<= ${LIMIT}`, String(value));
    } else if (value > baseCx[key]) {
        fail('complexidade de funcao existente aumentou', `${file}:${line} funcao ${fn}`,
            `<= ${baseCx[key]} (valor da baseline)`, String(value));
    }
}

function compareAlerts(label, current, base) {
    const seen = {};
    for (const i of current.items) {
        if (label === 'sonarjs' && i.rule === 'sonarjs/cognitive-complexity' && i.file === TARGET_FILE) continue; // tratado acima
        seen[i.fp] = (seen[i.fp] || 0) + 1;
        const allowed = base.fingerprints[i.fp] || 0;
        if (seen[i.fp] > allowed) {
            fail(`alerta novo da analise estatica (${label}, regra ${i.rule})`, `${i.file}:${i.line}:${i.column} ${i.message}`,
                `nenhum alerta ${i.rule} que nao existisse na baseline (trecho igual ja alertado: ${allowed})`, `alerta novo nesta linha`);
        }
    }
}
compareAlerts('sonarjs', sensor, baseline.sensor);
// O lint do projeto roda sem configuracao inline; os alertas que a baseline ja
// tinha por causa disso (comentarios eslint-disable antigos) contam como baseline.
compareAlerts('eslint do projeto', project, baseline.project);

// -------------------------------------------------- 5. testes
const tape = spawnSync(path.join(ROOT, 'node_modules/.bin/tape'), ['test/**/*.js'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 10 * 60 * 1000 });
if (tape.status !== 0) {
    const out = `${tape.stdout || ''}\n${tape.stderr || ''}`;
    const lines = out.split('\n');
    const notOk = [];
    lines.forEach((l, idx) => {
        if (/^\s*not ok\b/.test(l)) {
            const ctx = lines.slice(idx + 1, idx + 12).filter((x) => /^\s*(operator|expected|actual|at):/.test(x)).map((x) => x.trim());
            notOk.push(`${l.trim()}  ${ctx.join(' | ')}`);
        }
    });
    const summary = notOk.length ? notOk.slice(0, 15).join('\n        ') + (notOk.length > 15 ? `\n        ... e mais ${notOk.length - 15}` : '')
        : out.trim().split('\n').slice(-15).join('\n        ');
    fail('testes falhando', summary, 'todos os testes passando (tape exit 0)', `exit ${tape.status}${tape.error ? ' ' + tape.error.message : ''}`);
}

// -------------------------------------------------- resultado
if (failures.length) {
    const body = failures.map((f, i) => `${i + 1}. [O QUE] ${f.what}\n   [ONDE] ${f.where}\n   [ESPERADO] ${f.expected}\n   [OBTIDO] ${f.got}`).join('\n\n');
    console.error(`SENSOR: REPROVADO (${failures.length} problema(s)) - commit bloqueado\nBASE ${BASE.slice(0, 10)} | criterio: complexidade cognitiva <= ${LIMIT} em ${TARGET_FILE}, sem alertas novos, sem supressoes, testes passando, arquivos protegidos intactos\n\n${body}\n`);
    process.exit(1);
}
const cx = Object.entries(sensor.complexity).filter(([k]) => k.startsWith(TARGET_FILE)).map(([k, v]) => `${k.split('::')[1]}=${v.value}`).join(', ');
console.log(`SENSOR: APROVADO - ${TARGET_FUNCTION} e funcoes novas <= ${LIMIT}; acima do limite restam so as da baseline (${cx || 'nenhuma'}); sem alertas novos; sem supressoes; testes passando; protegidos intactos.`);
process.exit(0);
