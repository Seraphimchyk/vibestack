export interface ParsedJunitTestCase {
  readonly classname: string;
  readonly name: string;
  readonly file?: string;
  readonly status: "passed" | "failed" | "skipped";
  readonly durationMs: number;
  readonly failureMessages: readonly string[];
}

const XML_ATTRS = '(?:"[^"]*"|\'[^\']*\'|[^>"\'/]|/(?!>))*';
const TESTCASE_RE = new RegExp(`<testcase\\b(${XML_ATTRS})(?:\\/>|>([\\s\\S]*?)<\\/testcase>)`, "g");
const FAIL_RE = new RegExp(`<(failure|error)\\b(${XML_ATTRS})(?:\\/>|>([\\s\\S]*?)<\\/\\1>)`, "g");
const OUTPUT_TAG_RE = new RegExp(`<(system-out|system-err)\\b${XML_ATTRS}(?:\\/>|>[\\s\\S]*?<\\/\\1>)`, "g");
const NAMED_XML_ENTITIES: Readonly<Record<string, string>> = {
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  amp: "&",
};

function decodeEntitiesOnly(text: string): string {
  return text.replace(/&(?:#x([0-9a-fA-F]+)|#([0-9]+)|(lt|gt|quot|apos|amp));/g, (raw, hex?: string, dec?: string, named?: string) => {
    if (hex !== undefined) {
      const code = Number.parseInt(hex, 16);
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : raw;
    }
    if (dec !== undefined) {
      const code = Number.parseInt(dec, 10);
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : raw;
    }
    return (named !== undefined ? NAMED_XML_ENTITIES[named] : undefined) ?? raw;
  });
}

function decodeXmlText(text: string): string {
  let out = "";
  let last = 0;
  for (const match of text.matchAll(/<!\[CDATA\[([\s\S]*?)\]\]>/g)) {
    const index = match.index ?? 0;
    if (index > last) out += decodeEntitiesOnly(text.slice(last, index));
    out += match[1] ?? "";
    last = index + match[0].length;
  }
  if (last < text.length) out += decodeEntitiesOnly(text.slice(last));
  return out;
}

function parseXmlAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of rawAttrs.matchAll(attrRe)) {
    const key = match[1]!;
    const val = match[2] ?? match[3] ?? "";
    attrs[key] = decodeEntitiesOnly(val);
  }
  return attrs;
}

/** Zero-dependency JUnit / xUnit XML parser shared by Swift and Gradle QA runners. */
export function parseJunitXml(xml: string): ParsedJunitTestCase[] {
  const cases: ParsedJunitTestCase[] = [];

  for (const match of xml.matchAll(TESTCASE_RE)) {
    const attrs = parseXmlAttributes(match[1] ?? "");
    const body = (match[2] ?? "").replace(OUTPUT_TAG_RE, "");
    const classname = attrs.classname ?? "";
    const name = attrs.name ?? "test";
    const file = attrs.file;
    const rawTime = attrs.time ? Number.parseFloat(attrs.time) : 0;
    const durationMs = Number.isFinite(rawTime) && rawTime >= 0 ? Math.round(rawTime * 1000) : 0;

    const failureMessages: string[] = [];
    let status: "passed" | "failed" | "skipped" = "passed";

    for (const fMatch of body.matchAll(FAIL_RE)) {
      status = "failed";
      const fAttrs = parseXmlAttributes(fMatch[2] ?? "");
      const msg = (fAttrs.message ?? "").trim();
      const inner = decodeXmlText((fMatch[3] ?? "").trim()).trim();
      const combined = [msg, inner].filter(Boolean).join("\n");
      if (combined) failureMessages.push(combined);
      else failureMessages.push(`${classname ? `${classname}.` : ""}${name} failed`);
    }

    if (status !== "failed" && /<skipped\b/.test(body)) {
      status = "skipped";
    }

    cases.push({
      classname,
      name,
      ...(file ? { file } : {}),
      status,
      durationMs,
      failureMessages,
    });
  }

  return cases;
}
