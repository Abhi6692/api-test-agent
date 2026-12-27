# api-test-agent

> **A newer version is part of [ai-qe-toolkit](https://github.com/Abhi6692/ai-qe-toolkit#api-tester).** On 9 sample APIs it had never seen, it found 157 of 199 planted bugs. This version found 81.

[![CI](https://github.com/Abhi6692/api-test-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/Abhi6692/api-test-agent/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6)
![OpenAPI](https://img.shields.io/badge/OpenAPI-3.x-6BA539)
![License: MIT](https://img.shields.io/badge/license-MIT-green)

**Point it at an OpenAPI spec. It designs the tests a good API tester would, runs them, and hands you bug reports with a curl command for each one.**

```bash
npx tsx src/cli.ts run --spec openapi.yaml --base-url https://staging.example.com --auth "Bearer $TOKEN"
```

Run on the included demo API (which has four planted bugs), it finds all four and nothing else:

```text
25/29 cases passed · 4 finding(s)
  CRITICAL DELETE /orders/{orderId} works without authentication
  HIGH     POST /orders crashes (500) when couponCode one above maximum length (13)
  MEDIUM   GET /orders/{orderId} response does not match the contract: (root) must have required property 'createdAt'
  MEDIUM   POST /orders accepts invalid input: "quantity" below minimum (0)
```

Against the fixed version of the same API it reports **zero findings**. CI checks both, so false positives break the build too.

## What it tests

Classic test design techniques, applied to every operation in the spec:

| Technique | Example generated from the spec |
| --- | --- |
| Happy path | valid request with required fields, then with all optional fields too |
| Boundary values | `quantity` 0 / 1 / 10 / 11 for `minimum: 1, maximum: 10`; strings at min-1, min, max, max+1 length |
| Equivalence partitions | wrong JSON type for every field, value outside the `enum`, bad `email` format, `pattern` mismatch |
| Required fields | each required field removed, one at a time |
| Strict schemas | unknown field when `additionalProperties: false` |
| Security | secured operation called without credentials must return 401/403 |
| Not found | unknown id on a path parameter returns 404 |
| **Contract** | every response body validated against the documented schema for that status |
| **Business rules** (`--ai`) | Claude reads summaries and descriptions ("SAVE10 gives 10% off") and adds cases with expected values |

Every response is also checked for **5xx** (always a bug) and **undocumented status codes**.

Test data is generated from the schema and respects formats and patterns. A max-length email is still a valid email (`aaa…@example.com`, exactly 80 characters). The test suite checks that every "should be accepted" body is valid per the spec and every "should be rejected" body is invalid, so the generator can't quietly produce tests that pass for the wrong reason.

## Findings, not just failures

Failed cases are grouped into **findings**: one per root cause, ranked by severity.

| Severity | When |
| --- | --- |
| 🟥 critical | secured operation succeeds without credentials |
| 🟧 high | 5xx on any input |
| 🟨 medium | invalid input accepted, valid input rejected, response breaks the contract, business rule wrong |
| ⬜ low | undocumented status code |

Each finding in `reports/report.md` includes the expected and actual result, the response body, and a **ready-to-paste curl command** to reproduce it. With `--ai`, Claude also drafts a Jira-style report (impact, steps, likely cause) from those facts only.

Outputs: `report.md`, `junit.xml` (for any CI dashboard), `findings.json`.

## Quick start

```bash
npm install
npm run demo-api            # Acme Orders API on :3000, with 4 planted bugs
npm run demo                # generate, run, report -> reports/report.md

npx tsx src/cli.ts plan --spec demo-api/openapi.yaml    # just list the 29 cases

# with business-rule cases and bug report drafts from Claude
ANTHROPIC_API_KEY=sk-ant-... npx tsx src/cli.ts run --spec demo-api/openapi.yaml \
  --base-url http://localhost:3000 --auth "Bearer demo-staff-token" --ai
```

### CLI

```text
api-agent plan --spec <openapi.yaml>
api-agent run  --spec <openapi.yaml> --base-url <url> [--auth "Bearer …"] [--ai] [--out reports] [--fail-on high]
```

`--fail-on critical|high|medium|low|none` controls the exit code, so you can gate a pipeline on real defects only.

### Path parameters

Ids are resolved per case: the parameter's `example` if there is one, otherwise a **fresh resource** created through the matching `POST` (or the operation named in `x-create-with`). Every case gets its own data, and destructive operations run last.

## Design notes

- **Rules first, AI second.** The deterministic engine finds the planted bugs without any model. Claude is used where rules can't help: reading prose business rules and writing bug reports for humans. Suggestions from Claude are schema-checked, and malformed ones are dropped.
- **AI output is verified, not trusted.** An expected value from Claude becomes an assertion that the real API must satisfy.
- **Only safe actions.** Point it at test environments. It creates and deletes data.

## Project layout

```text
src/
  spec.ts       OpenAPI 3 loader, $ref resolution
  samples.ts    schema-aware test data
  generate.ts   test design techniques -> cases
  runner.ts     execution, judging, contract validation (ajv), findings
  ai.ts         Claude: business-rule cases, bug report drafts
  report.ts     Markdown + JUnit
  cli.ts
demo-api/       Acme Orders API (fictional) + its OpenAPI spec, 4 planted bugs, --fixed mode
tests/          20 vitest tests, including the "finds all 4 bugs / zero false positives" checks
```

## License

MIT © Abhishek Sarkar
