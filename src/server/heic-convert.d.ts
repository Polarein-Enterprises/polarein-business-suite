declare module "heic-convert" {
  export default function convert(opts: { buffer: Uint8Array | ArrayBuffer; format: "JPEG" | "PNG"; quality?: number }): Promise<ArrayBuffer>;
}
