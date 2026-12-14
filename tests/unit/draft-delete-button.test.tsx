// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DraftDeleteButton } from "../../app/shared/ui/draft-delete-button";
import { HrConfirmDeleteButton } from "../../app/features/hr/components/hr-confirm-delete-button";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let container: HTMLDivElement, root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
function button(text: string) {
  return [...document.body.querySelectorAll("button")].find((item) => item.textContent === text)!;
}

it("confirms, retains the refusal for retry and prevents duplicate pending writes", async () => {
  let finish: () => void = () => {};
  const onDelete = vi
    .fn()
    .mockRejectedValueOnce(new Error("Draft is still in use."))
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
  const rowClick = vi.fn();
  document.body.addEventListener("click", rowClick, { once: true });
  await act(async () => root.render(<DraftDeleteButton label="Delete PO-001" onDelete={onDelete} />));
  const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Delete PO-001"]')!;
  await act(async () => trigger.click());
  expect(rowClick).not.toHaveBeenCalled();
  document.body.removeEventListener("click", rowClick);
  expect(onDelete).not.toHaveBeenCalled();
  await act(async () => button("Cancel").click());
  expect(onDelete).not.toHaveBeenCalled();
  await act(async () => trigger.click());
  await act(async () => button("Delete draft").click());
  expect(document.body.textContent).toContain("Draft is still in use.");
  await act(async () => {
    button("Delete draft").click();
    button("Delete draft").click();
  });
  expect(onDelete).toHaveBeenCalledTimes(2);
  expect(button("Deleting…").disabled).toBe(true);
  expect(button("Cancel").disabled).toBe(true);
  await act(async () => finish());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("keeps a disabled draft action inert", async () => {
  const onDelete = vi.fn();
  await act(async () => root.render(<DraftDeleteButton label="Delete PO-001" onDelete={onDelete} disabled />));
  await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(onDelete).not.toHaveBeenCalled();
});

it("shows HR callback refusals and thrown errors inside its confirmation", async () => {
  const onConfirm = vi
    .fn()
    .mockResolvedValueOnce(false)
    .mockRejectedValueOnce(new Error("The version changed."))
    .mockResolvedValueOnce(undefined);
  await act(async () =>
    root.render(
      <HrConfirmDeleteButton
        label="Delete HR draft"
        title="Delete draft?"
        description="Retain audit history."
        onConfirm={onConfirm}
      />,
    ),
  );
  await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
  await act(async () => button("Delete").click());
  expect(document.querySelector('[role="alertdialog"] [role="alert"]')?.textContent).toContain("could not be deleted");
  await act(async () => button("Delete").click());
  expect(document.querySelector('[role="alertdialog"] [role="alert"]')?.textContent).toContain("version changed");
  await act(async () => button("Delete").click());
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(onConfirm).toHaveBeenCalledTimes(3);
});
