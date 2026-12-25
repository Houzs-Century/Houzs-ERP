import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { CasePhoneEdit } from "./CasePhoneEdit";

describe("CasePhoneEdit", () => {
  test("a number stored with its country code keeps that country when edited", async () => {
    const onSave = vi.fn(async () => {});
    render(<CasePhoneEdit value="+6285263488632" onSave={onSave} />);
    expect(screen.getByLabelText("Country dial code").textContent).toContain("+62");
    const input = screen.getByLabelText("Phone") as HTMLInputElement;
    expect(input.value).toBe("85263488632");
    fireEvent.change(input, { target: { value: "85263488633" } });
    fireEvent.blur(input);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith("+6285263488633"));
  });

  test("picking another country saves the number under that country, not +60", async () => {
    const onSave = vi.fn(async () => {});
    render(<CasePhoneEdit value="085263488632" onSave={onSave} />);
    expect(screen.getByLabelText("Country dial code").textContent).toContain("+60");
    fireEvent.click(screen.getByLabelText("Country dial code"));
    fireEvent.click(screen.getByRole("option", { name: /Indonesia/ }));
    fireEvent.blur(screen.getByLabelText("Phone"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith("+6285263488632"));
  });

  test("leaving the field unchanged saves nothing, and clearing it saves null", async () => {
    const onSave = vi.fn(async () => {});
    render(<CasePhoneEdit value="+60123456789" onSave={onSave} />);
    const input = screen.getByLabelText("Phone");
    fireEvent.blur(input);
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(null));
  });

  test("a refused save shows the reason", async () => {
    const onSave = vi.fn(async () => {
      throw new Error("No permission");
    });
    render(<CasePhoneEdit value="+60123456789" onSave={onSave} />);
    const input = screen.getByLabelText("Phone");
    fireEvent.change(input, { target: { value: "123456780" } });
    fireEvent.blur(input);
    expect(await screen.findByText("No permission")).toBeTruthy();
  });
});
