// @vitest-environment jsdom
import React from "react";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { RequestLogDetail } from "@/types";
import { LogDetail } from "./LogDetail";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));

function renderError(fields: Partial<RequestLogDetail>) {
  const log: RequestLogDetail = {
    id: 1,
    request_time: "2026-12-27T00:00:00Z",
    retry_count: 0,
    retry_attempt_count: 0,
    retry_attempts: [],
    request_body: { private: "request-only" },
    ...fields,
  };
  render(<LogDetail log={log} />);
  return screen.queryByRole("region", { name: "detail.error" });
}

it("keeps the entire upstream string after the summary as plain text", () => {
  const raw = '  { "z": 1,\n "error": {"message":"<img src=x>"} }  ';
  const content = renderError({
    response_status: 400,
    error_info: "400 Bad Request",
    upstream_response_body: raw,
    response_body: { other: true },
  });
  expect(content?.textContent).toBe("400 Bad Request" + raw);
  expect(content?.querySelector("img")).toBeNull();
});

it.each([false, 0, [1, 2], { error: { message: "a" }, extra: 2 }, " raw "])(
  "shows the fallback %j without a summary",
  (body) => {
    const content = renderError({
      response_status: 503,
      upstream_response_body: "  ",
      response_body: body,
    });
    expect(content?.textContent).toBe(typeof body === "string" ? body : JSON.stringify(body));
  },
);

it.each([
  { response_status: 400 },
  { response_status: 500, response_body: "  " },
  { response_status: 200, upstream_response_body: "ok" },
  { response_status: 400, detail_available: false, response_body: "expired" },
])("omits empty or ineligible errors for %j", (fields) => {
  expect(renderError(fields)).toBeNull();
});

it.each([
  { response_status: 400, upstream_response_body: "same" },
  { response_status: 200, response_body: "success" },
  { response_status: 500, response_body: null },
])("shows only the summary for %j", (fields) => {
  const content = renderError({ ...fields, error_info: "same" });
  expect(content?.textContent).toBe("same");
  expect(content?.childElementCount).toBe(1);
});

it("shows a response alongside an error with no recorded HTTP status", () => {
  const content = renderError({ error_info: "failed", response_body: "details" });
  expect(content?.firstElementChild?.textContent).toBe("failed");
  expect(content?.lastElementChild?.textContent).toBe("details");
});

it.each([0, false])("does not report missing detail for %j alone", (body) => {
  const content = renderError({
    response_status: 400,
    request_body: undefined,
    response_body: body,
  });
  expect(content?.textContent).toBe(String(body));
  expect(screen.queryByText("detail.detailNotRecordedTitle")).toBeNull();
});
