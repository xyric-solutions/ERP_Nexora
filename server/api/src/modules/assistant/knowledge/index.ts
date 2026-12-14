import type { AssistantHelpLink } from "@nexora/contracts";
import { Bm25Index } from "./bm25.js";
import { createOperations, knowledgeModules } from "./catalogue.generated.js";
import { guides, verifiedPages } from "./guides.js";
import { notLiveMessage, notLiveModules } from "../not-live.js";

/** One retrievable piece of Nexora guidance. */
export interface KnowledgePassage {
  id: string;
  title: string;
  text: string;
  links: AssistantHelpLink[];
  keywords?: string;
}

const moduleById = new Map(knowledgeModules.map((module) => [module.id, module]));
const pageLabel = (moduleId: string, pageId: string) =>
  moduleById.get(moduleId)?.pages.find((page) => page.id === pageId);
const verified = new Set(verifiedPages.map((page) => `${page.module_id}/${page.page_id}`));

/** A link to a page, only when it is a working page (verified against the code), never to a prototype screen. */
export function pageLink(moduleId: string, pageId: string): AssistantHelpLink | undefined {
  if (!verified.has(`${moduleId}/${pageId}`)) return undefined;
  const page = pageLabel(moduleId, pageId);
  const owner = moduleById.get(moduleId);
  return page && owner
    ? { label: `${owner.label.split(" / ")[0]} › ${page.label}`, module_id: moduleId, page_id: pageId }
    : undefined;
}

/** "Sales > Invoices" style menu path for a page. */
export function menuPath(moduleId: string, pageId: string) {
  const owner = moduleById.get(moduleId);
  const page = pageLabel(moduleId, pageId);
  if (!owner || !page) return undefined;
  return [owner.label, page.group, page.label].filter(Boolean).join(" > ");
}

/** Guide text with each {{module/page}} written as the page's menu path; an unknown page is an error. */
export function renderGuideText(text: string) {
  return text.replace(/\{\{([a-z0-9-]+)\/([a-z0-9-]+)\}\}/g, (_match, moduleId: string, pageId: string) => {
    const path = menuPath(moduleId, pageId);
    if (!path) throw new Error(`Unknown page in a guide: ${moduleId}/${pageId}`);
    return path;
  });
}

const guideLinks = (pages: readonly (readonly [string, string])[]) =>
  pages
    .map(([moduleId, pageId]) => pageLink(moduleId, pageId))
    .filter((link): link is AssistantHelpLink => Boolean(link));

const readable = (field: string) => field.replace(/_id$/, "").replace(/_/g, " ");

function corpus(): KnowledgePassage[] {
  const passages: KnowledgePassage[] = [];
  for (const entry of knowledgeModules) {
    // Phase N (D19): a module whose screens are previews is one passage saying so; its pages are never
    // described as somewhere to go, and never linked.
    const preview = notLiveModules.find((module) => module.id === entry.id);
    if (preview) {
      passages.push({
        id: `module:${entry.id}`,
        title: `${entry.label} module`,
        keywords: entry.pages.map((page) => page.label).join(" "),
        text: notLiveMessage(preview),
        links: [],
      });
      continue;
    }
    const groups = new Map<string, string[]>();
    for (const page of entry.pages)
      groups.set(page.group ?? entry.label, [...(groups.get(page.group ?? entry.label) ?? []), page.label]);
    passages.push({
      id: `module:${entry.id}`,
      title: `${entry.label} module`,
      text: `${entry.label}: ${entry.description} Its menu has: ${[...groups].map(([group, pages]) => `${group} (${pages.join(", ")})`).join("; ")}.`,
      links: entry.pages.flatMap((page) => pageLink(entry.id, page.id) ?? []).slice(0, 3),
    });
    for (const page of entry.pages)
      passages.push({
        id: `page:${entry.id}/${page.id}`,
        title: page.label,
        text: `${page.label} is in the ${entry.label} module, under ${menuPath(entry.id, page.id)}.${verified.has(`${entry.id}/${page.id}`) ? "" : " This screen is a preview and may not be connected to your data yet."}`,
        links: [pageLink(entry.id, page.id)].filter((link): link is AssistantHelpLink => Boolean(link)),
      });
  }
  for (const operation of createOperations) {
    const lines =
      operation.lines
        ?.map(
          (line) =>
            ` Each ${readable(line.field).replace(/s$/, "")} line takes: ${line.fields.map(readable).join(", ")}.`,
        )
        .join("") ?? "";
    passages.push({
      id: `fields:${operation.schema}`,
      title: `Fields for a new ${operation.entity}`,
      // The entity name outweighs the long field list, so "fields for a new product" finds the product.
      keywords: `${operation.entity} ${operation.entity} ${operation.entity} create add new required fields`,
      text: `To create a ${operation.entity} you fill in${operation.required.length ? ` these required fields: ${operation.required.map(readable).join(", ")}` : " no required fields beyond the company"}.${operation.optional.length ? ` Optional fields: ${operation.optional.map(readable).join(", ")}.` : ""}${lines}`,
      links: guideLinks(guides.find((guide) => guide.fields?.includes(operation.schema))?.pages ?? []),
    });
  }
  for (const guide of guides)
    passages.push({
      id: `guide:${guide.id}`,
      title: guide.title,
      text: renderGuideText(guide.text),
      links: guideLinks(guide.pages),
      keywords: guide.keywords,
    });
  return passages;
}

export const knowledgePassages: readonly KnowledgePassage[] = corpus();
const index = new Bm25Index(
  knowledgePassages,
  (passage) => `${passage.title} ${passage.title} ${passage.keywords ?? ""} ${passage.text}`,
);

/** The passages most relevant to a question (at most `limit`), weakest matches dropped. */
export function searchKnowledge(query: string, limit = 6): KnowledgePassage[] {
  const hits = index.search(query, limit);
  const best = hits[0]?.score ?? 0;
  // A weak best match means the corpus has nothing on this question.
  if (best < 2) return [];
  return hits.filter((hit) => hit.score >= best * 0.35).map((hit) => hit.item);
}

/**
 * Test report 2026-12-10 (issue 13): a how-to question one written guide clearly answers is answered
 * from that guide at once, without a model call. Only guides qualify (pages and field lists need the
 * model to phrase an answer), and only a strong match well ahead of the next passage.
 */
export function confidentGuide(question: string): KnowledgePassage | undefined {
  const [top, next] = index.search(question, 2);
  if (!top || !top.item.id.startsWith("guide:") || top.score < 12) return undefined;
  return !next || top.score >= next.score * 1.2 ? top.item : undefined;
}
