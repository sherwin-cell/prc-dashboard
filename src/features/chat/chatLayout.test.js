import { describe, expect, it } from "vitest";
import { LIST_COLLAPSED, LIST_DEFAULT, LIST_MAX, LIST_MIN, listSizeAt, loadListSize, saveListSize } from "./chatLayout";

const memory = () => {
  const data = {};
  return { getItem: (k) => data[k] ?? null, setItem: (k, v) => (data[k] = v) };
};

describe("resizable conversation list", () => {
  it("dragging the line sets the width within limits", () => {
    expect(listSizeAt(400)).toEqual({ collapsed: false, width: 400 });
    expect(listSizeAt(200)).toEqual({ collapsed: false, width: LIST_MIN });
    expect(listSizeAt(900)).toEqual({ collapsed: false, width: LIST_MAX });
  });

  it("dragging far left collapses to avatars", () => {
    expect(listSizeAt(120)).toEqual({ collapsed: true, width: LIST_COLLAPSED });
  });

  it("the size is remembered; bad or missing values fall back to the default", () => {
    const s = memory();
    expect(loadListSize(s)).toEqual({ collapsed: false, width: LIST_DEFAULT });
    saveListSize({ collapsed: false, width: 430 }, s);
    expect(loadListSize(s)).toEqual({ collapsed: false, width: 430 });
    saveListSize({ collapsed: true, width: LIST_COLLAPSED }, s);
    expect(loadListSize(s).collapsed).toBe(true);
    s.setItem("supportChats.list", "{oops");
    expect(loadListSize(s)).toEqual({ collapsed: false, width: LIST_DEFAULT });
  });
});
