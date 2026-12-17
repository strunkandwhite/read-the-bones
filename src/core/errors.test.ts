import { describe, it, expect } from "vitest";
import { AppError, NotFoundError } from "./errors";

describe("AppError", () => {
  it("sets message and statusCode", () => {
    const err = new AppError("something went wrong", 500);
    expect(err.message).toBe("something went wrong");
    expect(err.statusCode).toBe(500);
    expect(err.name).toBe("AppError");
  });

  it("is an instance of Error", () => {
    const err = new AppError("oops", 500);
    expect(err).toBeInstanceOf(Error);
  });
});

describe("NotFoundError", () => {
  it("sets statusCode to 404", () => {
    const err = new NotFoundError("Draft not found");
    expect(err.statusCode).toBe(404);
    expect(err.message).toBe("Draft not found");
    expect(err.name).toBe("NotFoundError");
  });

  it("is instanceof AppError and Error", () => {
    const err = new NotFoundError("missing resource");
    expect(err).toBeInstanceOf(AppError);
    expect(err).toBeInstanceOf(Error);
  });
});
