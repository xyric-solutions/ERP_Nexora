export type PrototypeRoute = { moduleId: string; pageId: string; recordRef?: string };

export function hashForRoute(route: PrototypeRoute): string {
  const recordPath = route.recordRef ? `/${encodeURIComponent(route.recordRef)}` : "";
  return `#/${route.moduleId}/${route.pageId}${recordPath}`;
}
