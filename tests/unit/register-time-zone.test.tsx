// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RegisterPage from "../../app/register/page";

const { registerOrganisation } = vi.hoisted(() => ({ registerOrganisation: vi.fn() }));
vi.mock("../../app/lib/session/session-provider", () => ({
  useSession: () => ({ api: { registerOrganisation, checkRegistrationEmail: vi.fn() }, session: null, logout: vi.fn() }),
}));

let host: HTMLDivElement;
let root: Root;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const select = (id: string) => host.querySelector<HTMLSelectElement>(`#${id}`)!;
const choices = (id: string) => [...select(id).options].filter((option) => !option.disabled).map((option) => option.value);
function choose(id: string, value: string) {
  act(() => {
    const element = select(id);
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<RegisterPage />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("registration time zone", () => {
  it("shows the selected country's zones below the country, preselecting a country's only zone", () => {
    expect(choices("time-zone")).toEqual(["Asia/Karachi"]);
    expect(select("time-zone").value).toBe("Asia/Karachi");
    expect(select("time-zone").selectedOptions[0]!.textContent).toBe("(UTC+05:00) Asia/Karachi");
    // The field comes after the country in the form.
    const order = [...host.querySelectorAll("select")].map((element) => element.id);
    expect(order.indexOf("time-zone")).toBeGreaterThan(order.indexOf("country"));

    choose("country", "AE");
    expect(choices("time-zone")).toEqual(["Asia/Dubai"]);
    expect(select("time-zone").value).toBe("Asia/Dubai");
  });

  it("makes the person choose for a country with several zones, and resets when the country changes", () => {
    choose("country", "US");
    expect(select("time-zone").value).toBe("");
    expect(choices("time-zone")).toEqual(expect.arrayContaining(["America/New_York", "America/Chicago", "America/Los_Angeles"]));
    choose("time-zone", "America/Chicago");
    expect(select("time-zone").value).toBe("America/Chicago");
    choose("country", "PK");
    expect(select("time-zone").value).toBe("Asia/Karachi");
  });
});
