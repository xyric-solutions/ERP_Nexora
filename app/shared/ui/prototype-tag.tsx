import { Badge } from "@/components/ui/badge";

/** Marks a tile whose figures are sample data, so it is never read as the company's own (CEO and role dashboards). */
export function PrototypeTag() {
  return (
    <Badge variant="outline" className="shrink-0 text-xs font-medium" title="Sample data, not your company's figures">
      Prototype
    </Badge>
  );
}
