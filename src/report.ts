import type { CaseResult, Finding, Severity } from './types.js';

const ICON: Record<Severity, string> = { critical: '🟥', high: '🟧', medium: '🟨', low: '⬜' };
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function toMarkdown(title: string, baseUrl: string, results: CaseResult[], findings: Finding[], aiReports?: string): string {
  const passed = results.filter((r) => r.pass).length;
  const bySev = (s: Severity) => findings.filter((f) => f.severity === s).length;

  const ops = [...new Set(results.map((r) => `${r.case.method} ${r.case.path}`))];
  const coverage = ops
    .map((op) => {
      const rs = results.filter((r) => `${r.case.method} ${r.case.path}` === op);
      const techniques = [...new Set(rs.map((r) => r.case.technique))].join(', ');
      return `| \`${op}\` | ${rs.length} | ${rs.filter((r) => r.pass).length} | ${techniques} |`;
    })
    .join('\n');

  const findingsMd = findings.length
    ? findings
        .map(
          (f) => `### ${ICON[f.severity]} ${f.id} · ${f.severity.toUpperCase()} · ${f.title}

**Technique:** ${f.technique}${f.field ? ` on \`${f.field}\`` : ''} · **Seen in:** ${f.evidence.length} case(s)

**Expected:** ${f.expected}

**Actual:**
\`\`\`text
${f.actual}
\`\`\`

**Reproduce:**
\`\`\`bash
${f.curl}
\`\`\``,
        )
        .join('\n\n')
    : '_No findings. Every case behaved as the spec says._';

  return `# API test report: ${title}

Target: \`${baseUrl}\` · ${results.length} cases · ${passed} passed · **${findings.length} finding(s)**: ${(['critical', 'high', 'medium', 'low'] as Severity[]).map((s) => `${ICON[s]} ${bySev(s)} ${s}`).join(' · ')}

## Findings

${findingsMd}

${aiReports ? `## Bug reports (drafted by Claude)\n\n${aiReports}\n` : ''}
## Coverage

| Operation | Cases | Passed | Techniques |
|---|---|---|---|
${coverage}
`;
}

export function toJUnit(title: string, results: CaseResult[]): string {
  const failures = results.filter((r) => !r.pass).length;
  const cases = results
    .map((r) => {
      const open = `    <testcase classname="${esc(r.case.operationId)}" name="${esc(r.case.title)}" time="${(r.durationMs / 1000).toFixed(3)}"`;
      if (r.pass) return `${open} />`;
      return `${open}>\n      <failure message="${esc(r.problems[0])}">${esc(`${r.problems.join('\n')}\n\n${r.case.method} ${r.url}\nRequest: ${JSON.stringify(r.requestBody)}\nResponse ${r.status}: ${JSON.stringify(r.responseBody)}`)}</failure>\n    </testcase>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="api-test-agent" tests="${results.length}" failures="${failures}">
  <testsuite name="${esc(title)}" tests="${results.length}" failures="${failures}">
${cases}
  </testsuite>
</testsuites>
`;
}
