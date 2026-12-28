import { camelCase, IMAGE, looksLikeDate, PIXEL, QUERY } from "./runtime/values.js";

/** `authorId`, `parent_id`, `activeTab`, `selectedKey` */
const REFERENCE = /[a-z]Id$|_id$|^(active|current|selected|default)[A-Z]/;

/** What a text of this name looks like, and in a list, where the code around it counts with `i`. The first match counts. */
const TEXTS: [name: Pick<RegExp, "test">, alone: string, inList?: string][] = [
  // Sanity's image builder refuses any other form of a reference.
  [/^_ref$/, `"image-0000-16x16-png"`],
  [IMAGE, JSON.stringify(PIXEL)],
  [/currency(Code)?$/i, `"USD"`],
  [/(locale|language|lang)$/i, `"en-US"`],
  [/country(Code)?$/i, `"US"`],
  [/countryName$/i, `"Canada"`],
  [/time_?zone$/i, `"UTC"`],
  [/^max$/i, `"20"`, "`${i + 20}`"],
  [/(amount|price|total|cost|balance|quantity|qty)$|^min$/i, `"3"`, "`${i + 1}`"],
  // Absolute, since `new URL(href)` takes nothing else.
  [/(url|website|href)$/i, `"https://example.com/"`, "`https://example.com/${i}`"],
  [/([Ll]ink|LINK|[Pp]ath|PATH)$|^to$|To$/, `"#"`, "`#${i}`"],
  [/(phone|mobile)(Number)?$/i, `"+1 202 555 1000"`, "`+1 202 555 ${1000 + i}`"],
  [/^month$/i, `"2024-03"`],
  // Goes into createElement().
  [/^as$/, `"div"`],
  [{ test: looksLikeDate }, `"2024-01-01T12:00:00.000Z"`],
  [/colou?r$/i, `"#3366ff"`],
  [/email/i, `"user@example.com"`, "`user${i}@example.com`"],
  [/uuid$|^guid$/i, `"00000000-0000-4000-8000-000000000000"`, "`00000000-0000-4000-8000-${100000000000 + i}`"],
  [/(zip|postal)(_?code)?$|post_?code$/i, `"10001"`, "`${10001 + i}`"],
  [/^ip(Address)?$|Ip(Address)?$/, `"192.0.2.1"`, "`192.0.2.${i % 255}`"],
  [/^(domain|host)(Name)?$/i, `"example.com"`, "`${i}.example.com`"],
  [/mime_?type$/i, `"image/png"`],
  [/iban$/i, `"DE89370400440532013000"`],
  [/^isbn(13)?$/i, `"9780306406157"`],
  [/slug$/i, `"slug-0"`, "`slug-${i}`"],
  [/version$/i, `"1.2.3"`, "`1.2.${i}`"],
  // Whatever refers to another entry has to find it: ids count up, references stay among the first ones.
  [/^id$|order$/i, `"id-0"`, "`id-${i}`"],
  [REFERENCE, `"id-0"`, "`id-${i % 3}`"],
];

export function namedString(key: string, inList: boolean): string {
  const name = camelCase(key);
  if (!inList && QUERY.test(name) && !IMAGE.test(name)) return `""`;
  const [, alone, repeated = alone] = TEXTS.find(([pattern]) => pattern.test(name)) ?? [];
  if (alone && repeated) return inList ? repeated : alone;
  const word = name.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (letter) => letter.toUpperCase());
  if (name === "value" && !inList) return `"Value 0"`;
  return inList ? `\`${word.replace(/[`$\\]/g, "")} \${i}\`` : JSON.stringify(word);
}

export function namedNumber(name: string, inList: boolean): string {
  if (looksLikeDate(name)) return "1700000000000";
  if (/year$/i.test(name)) return "2024";
  if (/(page|index|offset|start|step)$/i.test(name) && !/^per/i.test(name)) return "1";
  if (/^(per|max|limit)|(count|total|rows|length|size|limit|max)$/i.test(name)) return "20";
  if (REFERENCE.test(name)) return inList ? "(i % 3) + 1" : "1";
  return inList ? "i + 1" : "3";
}
