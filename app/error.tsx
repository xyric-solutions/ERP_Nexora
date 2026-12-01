"use client";

import { Button } from "@/components/ui/button";

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="nx-system-state" role="alert">
      <h1 className="text-page leading-tight font-semibold">Workspace unavailable</h1>
      <p>The page could not be loaded.</p>
      <Button type="button" variant="outline" onClick={reset}>
        Try again
      </Button>
    </main>
  );
}
