import assert from "node:assert/strict";
import { test } from "node:test";
import { bareUrl, formatTime, isAllowedEmbedSrc, isThumbSrc, parseTime, playerSrc, thumbSrc, toEmbed, videoRef } from "./embeds";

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

test("videoRef: YouTube, Vimeo and Loom links with their start time", () => {
  const yt = (id: string, start = 0) => ({ provider: "YouTube", id, start });
  assert.deepEqual(videoRef("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), yt("dQw4w9WgXcQ"));
  assert.deepEqual(videoRef("https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=42"), yt("dQw4w9WgXcQ", 42));
  assert.deepEqual(videoRef("https://youtu.be/dQw4w9WgXcQ?t=1m30s"), yt("dQw4w9WgXcQ", 90));
  assert.deepEqual(videoRef("https://youtube.com/shorts/abc_DEF-1"), yt("abc_DEF-1"));
  assert.deepEqual(videoRef("https://www.youtube.com/embed/dQw4w9WgXcQ?start=7"), yt("dQw4w9WgXcQ", 7));
  assert.deepEqual(videoRef("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"), yt("dQw4w9WgXcQ"));
  assert.deepEqual(videoRef("https://vimeo.com/76979871#t=30s"), { provider: "Vimeo", id: "76979871", start: 30 });
  assert.deepEqual(videoRef("https://player.vimeo.com/video/76979871"), { provider: "Vimeo", id: "76979871", start: 0 });
  assert.deepEqual(videoRef("https://www.loom.com/share/0123abcd?t=12"), { provider: "Loom", id: "0123abcd", start: 12 });
  assert.deepEqual(videoRef("https://loom.com/embed/0123abcd"), { provider: "Loom", id: "0123abcd", start: 0 });
  for (const u of ["https://youtube.com/watch?v=<x>", "https://youtube.com.evil.com/watch?v=abc", "https://vimeo.com/staff", "https://www.loom.com/looms", "https://figma.com/file/x", "javascript:alert(1)", "nope"])
    assert.equal(videoRef(u), null, u);
});

test("playerSrc adds the play options in each provider's own words", () => {
  const yt = videoRef("https://youtu.be/abc?t=5")!;
  assert.equal(playerSrc(yt), "https://www.youtube-nocookie.com/embed/abc?start=5");
  assert.equal(
    playerSrc(yt, { autoplay: true, muted: true, loop: true, controls: false, start: 70 }),
    "https://www.youtube-nocookie.com/embed/abc?start=70&autoplay=1&mute=1&loop=1&playlist=abc&controls=0&enablejsapi=1&playsinline=1&rel=0",
  );
  assert.equal(playerSrc(videoRef("https://vimeo.com/1")!, { autoplay: true, loop: true, start: 9 }), "https://player.vimeo.com/video/1?autoplay=1&loop=1#t=9s");
  assert.equal(playerSrc(videoRef("https://www.loom.com/share/ab")!, { autoplay: true, start: 3 }), "https://www.loom.com/embed/ab?autoplay=1&t=3");
});

test("mm:ss parsing and formatting", () => {
  assert.equal(parseTime("1:30"), 90);
  assert.equal(parseTime("01:02:03"), 3723);
  assert.equal(parseTime("0:05"), 5);
  assert.equal(parseTime(" 45 "), 45);
  assert.equal(parseTime("2m"), 120);
  assert.equal(parseTime("1h2m3s"), 3723);
  for (const bad of ["", "1:60", "a:bc", "1::2", "-5", "1.5", "m"]) assert.equal(parseTime(bad), null, bad);
  assert.equal(formatTime(75), "1:15");
  assert.equal(formatTime(5), "0:05");
  assert.equal(formatTime(3725), "1:02:05");
});

test("thumbnail proxy allowlist", () => {
  assert.ok(isThumbSrc("https://i.ytimg.com/vi/abc/maxresdefault.jpg"));
  assert.ok(isThumbSrc("https://i.vimeocdn.com/video/1-d_1280?region=us"));
  assert.ok(isThumbSrc("https://cdn.loom.com/sessions/thumbnails/ab-with-play.gif"));
  for (const bad of ["http://i.ytimg.com/vi/a.jpg", "https://i.ytimg.com.evil.com/a.jpg", "https://evil.com/i.ytimg.com/a.jpg", "https://u:p@i.ytimg.com/a.jpg", "https://i.ytimg.com:8443/a.jpg", "https://ytimg.com/a.jpg", "javascript:alert(1)", "/api/thumb?u=x"])
    assert.ok(!isThumbSrc(bad), bad);
  assert.equal(thumbSrc("https://i.ytimg.com/vi/a/hqdefault.jpg"), "/api/thumb?u=https%3A%2F%2Fi.ytimg.com%2Fvi%2Fa%2Fhqdefault.jpg");
  assert.equal(thumbSrc("/api/files/0b7c6c1e-5d3a-4c6e-9b1a-2f4e8d9c0a11"), "/api/files/0b7c6c1e-5d3a-4c6e-9b1a-2f4e8d9c0a11");
  assert.equal(thumbSrc("https://evil.com/x.jpg"), "");
  assert.equal(thumbSrc("/api/files/../../etc"), "");
});
