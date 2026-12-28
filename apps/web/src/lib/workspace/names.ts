import { headingLabel } from "@/lib/editor/heading-label";
import { markdownParser, splitBlocks, stripFrontmatter, stripMarkdown } from "@/lib/editor/markdown";

const WINDOWS_RESERVED_NAMES = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
]);

const RESERVED_HANDLES = new Set([
  "account",
  "accounts",
  "admin",
  "agent",
  "api",
  "assets",
  "auth",
  "blog",
  "changelog",
  "docs",
  "favicon",
  "help",
  "invites",
  "login",
  "logout",
  "notes",
  "org",
  "organization",
  "organizations",
  "profile",
  "register",
  "settings",
  "sign-in",
  "sign-up",
  "signup",
  "sitemap",
  "status",
  "support",
  "team",
  "user",
  "workspace",
  "workspaces",
]);

export function isReservedHandle(value: string) {
  return RESERVED_HANDLES.has(value.toLocaleLowerCase());
}

export const DEFAULT_NOTE_CONTENT = "";
const MAX_ENTRY_NAME_BYTES = 180;
const encoder = new TextEncoder();

export function sanitizeEntryName(value: string, fallback = "Untitled") {
  const sanitized = String(value || "")
    .normalize("NFC")
    .replace(/[\\/]+/g, " ")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "");

  const nextValue = truncateEntryName(sanitized || fallback, "", fallback);
  return WINDOWS_RESERVED_NAMES.has(nextValue.toLocaleLowerCase())
    ? truncateEntryName(nextValue, " 1", fallback)
    : nextValue;
}

export function allocateUniqueEntryName(
  desiredName: string,
  siblingNames: Array<string | null | undefined>,
  fallback = "Untitled",
) {
  const baseName = sanitizeEntryName(desiredName, fallback);
  const usedNames = new Set(
    siblingNames
      .filter(
        (name): name is string =>
          typeof name === "string" && name.trim().length > 0,
      )
      .map((name) => name.toLocaleLowerCase()),
  );

  if (!usedNames.has(baseName.toLocaleLowerCase())) {
    return baseName;
  }

  let suffix = 1;

  while (true) {
    const candidate = truncateEntryName(baseName, ` ${suffix}`, fallback);

    if (!usedNames.has(candidate.toLocaleLowerCase())) {
      return candidate;
    }

    suffix += 1;
  }
}

function leadingHeading(body: string) {
  const firstLine = body.trimStart().split(/\r?\n/, 1)[0];
  return /^#{1,6}(?:\s+|$)/.test(firstLine) ? firstLine : null;
}

function startsWithTable(block: string) {
  // Only the header and delimiter are needed, even for very large tables.
  const [header, delimiter] = block.split(/\r?\n/, 2);
  if (!delimiter || !header.includes("|")) return false;
  return markdownParser.parse(header + "\n" + delimiter).topNode.firstChild?.name === "Table";
}

function withoutImages(block: string) {
  if (!block.includes("![")) return block;
  let text = "";
  let offset = 0;
  markdownParser.parse(block).iterate({
    enter(node) {
      // Both Markdown images and ![[wiki embeds]] parse as Image.
      if (node.name !== "Image") return;
      text += block.slice(offset, node.from);
      offset = node.to;
      return false;
    },
  });
  return text + block.slice(offset);
}

export function deriveNoteName(content: string) {
  const body = stripFrontmatter(content);
  const heading = leadingHeading(body);
  if (heading && !heading.includes("![")) return sanitizeEntryName(headingLabel(heading));

  for (const block of splitBlocks(body)) {
    if (startsWithTable(block)) continue;
    const text = withoutImages(block).trim();
    const title = leadingHeading(text);
    const label = title ? headingLabel(title) : stripMarkdown(text);
    if (label) return sanitizeEntryName(label);
  }
  return "Untitled";
}

export function displayedNoteName({ name, content }: { name: string; content: string }) {
  const body = stripFrontmatter(content);
  const heading = leadingHeading(body);
  if (!heading && !name.includes("|") && !body.includes("![")) return name;

  // Only reinterpret generated names. Keep explicit names and collision suffixes.
  for (const block of heading ? [heading] : splitBlocks(body)) {
    const table = startsWithTable(block);
    if (table && !name.includes("|")) continue;
    if (!table && !heading && !block.includes("![")) return name;
    const generated = sanitizeEntryName(stripMarkdown(block));
    if (name.startsWith(generated)) {
      const suffix = name.slice(generated.length);
      if (!suffix || /^ [1-9]\d*$/.test(suffix)) {
        return truncateEntryName(deriveNoteName(content), suffix, "Untitled");
      }
    }
    if (!table) break;
  }
  return name;
}

export function truncateEntryName(value: string, suffix: string, fallback: string) {
  const maxBaseBytes = Math.max(0, MAX_ENTRY_NAME_BYTES - encoder.encode(suffix).length);
  // encodeInto stops at the last complete code point that fits the byte budget.
  const { read } = encoder.encodeInto(value, new Uint8Array(maxBaseBytes));
  const truncated = value.slice(0, read)
    .trim()
    .replace(/[. ]+$/g, "");
  const base = truncated || fallback;
  return `${base}${suffix}`;
}

export function sanitizeSlug(value: string, fallback = "workspace") {
  const normalized = String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return normalized || fallback;
}

export function splitFileName(fileName: string) {
  const index = fileName.lastIndexOf(".");
  if (index <= 0) {
    return { basename: fileName, extension: "" };
  }

  return {
    basename: fileName.slice(0, index),
    extension: fileName.slice(index),
  };
}
