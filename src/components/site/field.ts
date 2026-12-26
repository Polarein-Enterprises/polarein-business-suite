/*
 * The moving colour behind the PBS window. One shader, drawn at half size (it is soft, so nobody sees it), no library.
 * A new scene's colours spread like ink from the button that was pressed.
 */
const FRAG = `#version 300 es
precision highp float;
uniform vec2 uRes, uO; uniform float uT, uM, uCalm; uniform vec3 uA[4], uB[4]; out vec4 o;
float h(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * f * (f * (f * 6. - 15.) + 10.);
  return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p){ float a = .5, s = 0.; for (int k = 0; k < 4; k++) { s += a * n(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p; a *= .5; } return s; }
vec3 paint(vec3 c[4], float f, float fold, float room){
  vec3 x = mix(c[0], c[1], smoothstep(.18, .62, f) * room);
  x = mix(x, c[2], smoothstep(.3, .95, fold) * smoothstep(.3, .6, f) * room);
  return mix(x, c[3], pow(smoothstep(.5, 1., fold), 2.5) * smoothstep(.36, .66, f) * room);
}
void main(){
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y), uv = px / uRes, p = px / max(uRes.x, uRes.y);
  float t = uT * .035;
  vec2 q = vec2(fbm(p * 2.1 + t), fbm(p * 2.1 + vec2(5.2, 1.3) - t));
  vec2 r = vec2(fbm(p * 1.7 + q * 2.4 + vec2(1.7, 9.2) + t * .8), fbm(p * 1.7 + q * 2.4 + vec2(8.3, 2.8) - t * .7));
  float f = fbm(p * 1.5 + r * 2.2), fold = .5 + .5 * sin((p.x * 1.1 - p.y * 1.7 + r.x * 1.9 + q.y) * 9.);
  float side = uRes.x > uRes.y ? smoothstep(.16, .62, uv.x) : smoothstep(.22, .55, uv.y); /* quiet where the words are */
  vec2 e = abs(uv - .5) * (uRes.x > uRes.y ? vec2(1.3, .7) : vec2(.5, 1.2));
  float room = mix(side, smoothstep(.3, .66, length(e)), uCalm);
  vec3 a = paint(uA, f, fold, room), b = paint(uB, f, fold, room);
  float far = length(uRes) * 1.15, d = length(px - uO) + (fbm(p * 5. + q) - .5) * far * .3;
  float front = uM * far * 1.2 - far * .12, on = smoothstep(front, front - far * .14, d);
  vec3 c = mix(a, b, uM <= 0. ? 0. : uM >= 1. ? 1. : on);
  c += (h(px + fract(uT)) - .5) * .018;
  o = vec4(c, 1.);
}`;

export type Palette = [string, string, string, string];
const rgb = (p: Palette) => p.flatMap((hex) => [1, 3, 5].map((n) => parseInt(hex.slice(n, n + 2), 16) / 255));

export function startField(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "low-power" });
  if (!gl) return null;
  const p = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, "#version 300 es\nvoid main(){ gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4. - 1., 0., 1.); }"], [gl.FRAGMENT_SHADER, FRAG]] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    console.error("[pbs site] the colour field could not be drawn:", gl.getProgramInfoLog(p)); // the page keeps its flat colours
    return null;
  }
  gl.useProgram(p);
  gl.bindVertexArray(gl.createVertexArray());
  const u = Object.fromEntries(["uRes", "uO", "uT", "uM", "uCalm", "uA", "uB"].map((k) => [k, gl.getUniformLocation(p, k)]));
  let scale = 0.5;
  return {
    resize() {
      scale = canvas.clientWidth > 1600 ? 0.4 : 0.5;
      canvas.width = Math.max(1, Math.round(canvas.clientWidth * scale));
      canvas.height = Math.max(1, Math.round(canvas.clientHeight * scale));
      gl.viewport(0, 0, canvas.width, canvas.height);
    },
    draw(a: Palette, b: Palette, m: number, at: { x: number; y: number }, time: number, calm: number) {
      gl.uniform2f(u.uRes, canvas.width, canvas.height);
      gl.uniform2f(u.uO, at.x * scale, at.y * scale);
      gl.uniform1f(u.uT, time);
      gl.uniform1f(u.uM, m);
      gl.uniform1f(u.uCalm, calm);
      gl.uniform3fv(u.uA, rgb(a));
      gl.uniform3fv(u.uB, rgb(b));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}
