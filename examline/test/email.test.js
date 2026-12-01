import { escapeEmailHtml } from "../src/utils/email.ts";

describe("password reset email content", () => {
  it("escapes user-controlled HTML before email interpolation", () => {
    expect(escapeEmailHtml(`<img src=x onerror="alert('x')">&`))
      .toBe("&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;");
  });
});
