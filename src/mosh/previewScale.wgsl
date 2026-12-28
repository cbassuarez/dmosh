// One invocation writes a 4x2 tile of limited-range Rec.709 NV12.
// Rows are padded to whole words so narrow portraits can end on a half word.
@group(0) @binding(0) var image: texture_external;
@group(0) @binding(1) var bilinear: sampler;
@group(0) @binding(2) var<storage, read_write> pixels: array<u32>;
@group(0) @binding(3) var<uniform> curve: u32;

override sourceWidth: u32;
override sourceHeight: u32;
override width: u32;
override height: u32;

// External video textures may already carry the original nonlinear values,
// or be converted to sRGB on import. The first-frame check chooses the inverse.
fn originalRGB(c: vec3f) -> vec3f {
  if (curve == 0u) { return c; }
  let v = abs(c);
  let linear = select(pow((v + .055) / 1.055, vec3f(2.4)), v / 12.92, v < vec3f(.04045));
  if (curve == 1u) { return sign(c) * pow(linear, vec3f(1.0 / 1.961)); }
  return sign(c) * select(1.099 * pow(linear, vec3f(.45)) - .099,
                          linear * 4.5, linear < vec3f(.018));
}

fn yuv(c: vec3f) -> vec3f {
  let y = dot(c, vec3f(.2126, .7152, .0722));
  return vec3f(16.0 + y * 219.0, 128.0 + 224.0 * (c.b - y) / 1.8556,
               128.0 + 224.0 * (c.r - y) / 1.5748);
}

// Match the fixed-point box filter on each plane separately. A linear sample
// halfway between texels averages two at once. A final odd texel has weight 1.
fn box(pos: vec2u, subsample: u32) -> vec3f {
  let size = vec2u(sourceWidth, sourceHeight);
  let step = size * 65536u / vec2u(width, height);
  let start = (pos * step) >> vec2u(16);
  let extent = (((pos + 1u) * step) >> vec2u(16)) - start;
  var sum = vec3f(0);
  for (var j = 0u; j < extent.y; j += 2u) {
    for (var i = 0u; i < extent.x; i += 2u) {
      let offset = vec2u(i, j);
      let span = min(extent - offset, vec2u(2));
      let center = vec2f(start + offset) + .5 * vec2f(span);
      let uv = center * f32(subsample) / vec2f(size);
      let c = textureSampleBaseClampToEdge(image, bilinear, uv).rgb;
      sum += yuv(originalRGB(c)) * f32(span.x * span.y);
    }
  }
  let area = f32(extent.x * extent.y);
  return floor(round(sum) * floor(65536.0 / area) / 65536.0) / 255.0;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let pos = id.xy * vec2u(4, 2);
  if (pos.x >= width || pos.y >= height) { return; }
  var a: vec4f;
  var b: vec4f;
  var uv: vec4f;
  for (var i = 0u; i < 4u && pos.x + i < width; i += 2u) {
    let p = pos + vec2u(i, 0);
    a[i] = box(p, 1u).x;
    a[i + 1u] = box(p + vec2u(1, 0), 1u).x;
    b[i] = box(p + vec2u(0, 1), 1u).x;
    b[i + 1u] = box(p + vec2u(1, 1), 1u).x;
    let chroma = box(p / 2u, 2u).yz;
    uv[i] = chroma.x;
    uv[i + 1u] = chroma.y;
  }
  let row = (width + 3u) / 4u;
  let idx = pos.y * row + id.x;
  pixels[idx] = pack4x8unorm(a);
  pixels[idx + row] = pack4x8unorm(b);
  pixels[(height + id.y) * row + id.x] = pack4x8unorm(uv);
}
