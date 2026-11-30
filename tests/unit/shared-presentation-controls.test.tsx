// @vitest-environment jsdom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NativeSelect } from "../../app/components/ui/native-select";
import { Table } from "../../app/components/ui/table";
import { Input } from "../../app/components/ui/input";
import { LabeledField } from "../../app/shared/ui/labeled-field";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("Shared presentation preserves native controls", () => {
  it("preserves select validation, form names, refs and change values", () => {
    const onChange = vi.fn();
    const ref = createRef<HTMLSelectElement>();
    act(() =>
      root.render(
        <form>
          <NativeSelect ref={ref} name="currency" required defaultValue="" onChange={(e) => onChange(e.target.value)}>
            <option value="">Choose currency</option>
            <option value="PKR">Pakistan rupee</option>
          </NativeSelect>
        </form>,
      ),
    );
    const select = ref.current!;
    expect(select.validity.valueMissing).toBe(true);
    act(() => {
      select.value = "PKR";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledExactlyOnceWith("PKR");
    expect(select.validity.valid).toBe(true);
    expect(new FormData(container.querySelector("form")!).get("currency")).toBe("PKR");
  });

  it("retains multiple-selection semantics and disabled options", () => {
    act(() =>
      root.render(
        <NativeSelect multiple size={4} defaultValue={["a", "b"]} aria-label="Locations">
          <option value="a">Head office</option>
          <option value="b">Warehouse</option>
          <option value="c" disabled>
            Archived
          </option>
        </NativeSelect>,
      ),
    );
    const select = container.querySelector("select")!;
    expect(select.multiple).toBe(true);
    expect(select.size).toBe(4);
    expect([...select.selectedOptions].map((option) => option.value)).toEqual(["a", "b"]);
    expect(select.options[2].disabled).toBe(true);
  });

  it("links help text without replacing existing error descriptions or IDs", () => {
    act(() =>
      root.render(
        <>
          <p id="existing-error">Enter a name</p>
          <LabeledField label="Account name" hint="Use the registered name">
            <Input id="account-name" aria-describedby="existing-error" aria-invalid />
          </LabeledField>
        </>,
      ),
    );
    const input = container.querySelector("input")!;
    expect(container.querySelector("label")?.htmlFor).toBe("account-name");
    expect(input.getAttribute("aria-describedby")).toBe("existing-error account-name-hint");
    expect(document.getElementById("account-name-hint")?.textContent).toBe("Use the registered name");
    expect(input.getAttribute("aria-invalid")).toBe("true");
  });

  it("preserves table captions, scopes, row actions and print attributes", () => {
    const onClick = vi.fn();
    act(() =>
      root.render(
        <Table data-print-table="ledger">
          <caption>Account balances</caption>
          <thead>
            <tr>
              <th scope="col">Account</th>
            </tr>
          </thead>
          <tbody>
            <tr onClick={onClick}>
              <td>Trade receivables</td>
            </tr>
          </tbody>
        </Table>,
      ),
    );
    expect(container.querySelector("caption")?.textContent).toBe("Account balances");
    expect(container.querySelector("th")?.scope).toBe("col");
    expect(container.querySelector("table")?.getAttribute("data-print-table")).toBe("ledger");
    act(() => container.querySelector("tbody tr")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(onClick).toHaveBeenCalledOnce();
  });
});
