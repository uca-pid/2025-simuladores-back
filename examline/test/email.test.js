import { escapeEmailHtml } from "../src/utils/email.ts";

describe("password reset email content", () => {
  it("escapes user-controlled HTML before email interpolation", () => {
    expect(escapeEmailHtml(`<img src=x onerror="alert('x')">&`))
      .toBe("&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;");
  });

  it("does not log the reset link in production when no email provider is configured (#98)", async () => {
    const { NODE_ENV, RESEND_API_KEY } = process.env;
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    process.env.NODE_ENV = "production";
    delete process.env.RESEND_API_KEY;

    try {
      let email;
      jest.isolateModules(() => {
        email = require("../src/utils/email.ts");
      });
      await email.sendPasswordResetEmail("alumno@example.org", "Alumno", "token-secreto-123");

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0].join(" ")).not.toContain("token-secreto-123");
    } finally {
      process.env.NODE_ENV = NODE_ENV;
      if (RESEND_API_KEY !== undefined) process.env.RESEND_API_KEY = RESEND_API_KEY;
      warn.mockRestore();
    }
  });
});
