import assert from "node:assert/strict";
import { test } from "node:test";
import { bareUrl, isAllowedEmbedSrc, toEmbed } from "./embeds";

test("official embed URLs for supported providers", () => {
  const src = (u: string) => toEmbed(u)?.src;
  assert.equal(src("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42"), "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=42");
  assert.equal(src("https://youtu.be/dQw4w9WgXcQ"), "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
  assert.equal(src("https://youtube.com/shorts/abc_DEF-1"), "https://www.youtube-nocookie.com/embed/abc_DEF-1");
  assert.equal(src("https://vimeo.com/76979871"), "https://player.vimeo.com/video/76979871");
  assert.equal(src("https://www.figma.com/design/AbC123/My-file?node-id=1-2"), "https://embed.figma.com/design/AbC123?embed-host=pbs&node-id=1-2");
  assert.equal(src("https://www.loom.com/share/0123abcd"), "https://www.loom.com/embed/0123abcd");
  assert.equal(src("https://www.google.com/maps/place/Eiffel+Tower/@48.85,2.29,17z"), "https://maps.google.com/maps?q=Eiffel%20Tower&z=17&output=embed");
  assert.equal(src("https://www.google.com/maps/embed?pb=!1m18"), "https://www.google.com/maps/embed?pb=!1m18");
  assert.equal(src("https://codepen.io/team/pen/xyzAB"), "https://codepen.io/team/embed/xyzAB?default-tab=result");
  assert.equal(src("https://x.com/jack/status/20"), "https://platform.twitter.com/embed/Tweet.html?id=20&theme=dark&dnt=true");
  assert.equal(src("https://twitter.com/jack/status/20"), "https://platform.twitter.com/embed/Tweet.html?id=20&theme=dark&dnt=true");
  assert.equal(src("https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC"), "https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC");
  assert.equal(src("https://codesandbox.io/s/abc12"), "https://codesandbox.io/embed/abc12");
});

test("anything else is not an embed", () => {
  for (const u of ["https://example.com/watch?v=x", "javascript:alert(1)", "https://youtube.com/watch?v=<script>", "https://evil.com/youtube.com/watch?v=abc", "https://youtube.com.evil.com/watch?v=abc", "ftp://youtu.be/abc", "not a url", "https://x.com/jack"])
    assert.equal(toEmbed(u), null, u);
});

test("allowlist: https, listed host, no credentials or port", () => {
  assert.ok(isAllowedEmbedSrc("https://www.youtube-nocookie.com/embed/x"));
  assert.ok(!isAllowedEmbedSrc("http://www.youtube-nocookie.com/embed/x"));
  assert.ok(!isAllowedEmbedSrc("https://evil.example/embed"));
  assert.ok(!isAllowedEmbedSrc("https://u:p@codepen.io/a"));
  assert.ok(!isAllowedEmbedSrc("https://codepen.io:8443/a"));
  assert.ok(!isAllowedEmbedSrc("javascript:alert(1)"));
});

test("bareUrl takes one link and nothing else", () => {
  assert.equal(bareUrl("  https://youtu.be/abc \n"), "https://youtu.be/abc");
  assert.equal(bareUrl("see https://youtu.be/abc"), null);
  assert.equal(bareUrl("javascript:alert(1)"), null);
});
