#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { loadSpec } from './spec.js';
import { generateAll } from './generate.js';
import { Runner, toFindings } from './runner.js';
import { toJUnit, toMarkdown } from './report.js';
import { Claude, suggestCases, writeBugReports } from './ai.js';
import type { Severity, TestCase } from './types.js';

const RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, none: 99 };

const program = new Command().name('api-agent').description('Generate and run API tests from an OpenAPI spec, and report the bugs found.');

program
  .command('plan')
  .description('Print the test cases that would run, without calling the API')
  .requiredOption('-s, --spec <file>', 'OpenAPI 3 spec (YAML or JSON)')
  .action((o) => {
    const spec = loadSpec(o.spec);
    const cases = generateAll(spec.operations);
    for (const c of cases) console.log(`${c.method.padEnd(6)} ${c.path.padEnd(22)} [${c.technique}] ${c.title}`);
    console.log(`\n${cases.length} cases across ${spec.operations.length} operations`);
  });

program
  .command('run')
  .description('Generate, run and report')
  .requiredOption('-s, --spec <file>', 'OpenAPI 3 spec (YAML or JSON)')
  .requiredOption('-b, --base-url <url>', 'API base URL')
  .option('-a, --auth <header>', 'Authorization header value, e.g. "Bearer abc" (or env API_AUTH)')
  .option('--ai', 'use Claude for business-rule cases and bug report drafts (needs ANTHROPIC_API_KEY)')
  .option('-o, --out <dir>', 'report directory', 'reports')
  .option('--fail-on <severity>', 'exit 1 if a finding at or above this severity exists: critical | high | medium | low | none', 'high')
  .action(async (o) => {
    const spec = loadSpec(o.spec);
    let cases: TestCase[] = generateAll(spec.operations);
    const claude = o.ai ? new Claude() : undefined;
    if (o.ai && !process.env.ANTHROPIC_API_KEY) throw new Error('--ai needs ANTHROPIC_API_KEY');

    if (claude) {
      for (const op of spec.operations) {
        const extra = await suggestCases(op, claude).catch((e: Error) => (console.warn(`AI cases for ${op.operationId} skipped: ${e.message}`), []));
        cases.push(...extra);
      }
      console.log(`Claude added ${cases.filter((c) => c.source === 'ai').length} business-rule cases`);
    }

    console.log(`Running ${cases.length} cases against ${o.baseUrl}\n`);
    const runner = new Runner(spec.operations, { baseUrl: o.baseUrl.replace(/\/$/, ''), auth: o.auth ?? process.env.API_AUTH });
    const results = await runner.runAll(cases, (r) =>
      console.log(`${r.pass ? '✔' : '✘'} ${String(r.status).padEnd(3)} ${r.case.operationId.padEnd(12)} ${r.case.title}${r.pass ? '' : `\n      ${r.problems.join('\n      ')}`}`),
    );
    const findings = toFindings(results);
    const aiReports = claude && findings.length ? await writeBugReports(findings, claude).catch(() => undefined) : undefined;

    mkdirSync(o.out, { recursive: true });
    writeFileSync(join(o.out, 'report.md'), toMarkdown(spec.title, o.baseUrl, results, findings, aiReports));
    writeFileSync(join(o.out, 'junit.xml'), toJUnit(spec.title, results));
    writeFileSync(join(o.out, 'findings.json'), JSON.stringify(findings.map(({ evidence, ...f }) => ({ ...f, cases: evidence.map((e) => e.case.id) })), null, 2));

    console.log(`\n${results.filter((r) => r.pass).length}/${results.length} cases passed · ${findings.length} finding(s)`);
    for (const f of findings) console.log(`  ${f.severity.toUpperCase().padEnd(8)} ${f.title}`);
    console.log(`\nReport: ${join(o.out, 'report.md')}`);

    const threshold = RANK[o.failOn as Severity | 'none'] ?? RANK.high;
    process.exitCode = findings.some((f) => RANK[f.severity] <= threshold) ? 1 : 0;
  });

program.parseAsync().catch((err: Error) => {
  console.error(`error: ${err.message}`);
  process.exit(2);
});
