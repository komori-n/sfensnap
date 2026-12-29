//! Runs the character detector of `tools/model.py`, whose weights are built in.
//!
//! Maps lie in memory as [row][column][channel]. Convolutions of 3x3 go through
//! Winograd's F(4x4, 3x3), which needs a quarter of the multiplications.
#![no_std]
#![allow(static_mut_refs)]
use core::arch::wasm32::*;
use core::ptr::{copy_nonoverlapping, null, write_bytes};

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    unreachable()
}

type In = *const f32;
type Out = *mut f32;

/// Kernel size, channels in and out, and whether the stride is 1 for a 3x3.
const LAYERS: [(usize, usize, usize, bool); 21] = [
    (5, 1, 24, false), (3, 24, 48, false), (3, 48, 48, true), (3, 48, 48, true),
    (3, 48, 112, false), (3, 112, 112, true), (3, 112, 112, true), (3, 112, 112, true), (3, 112, 112, true),
    (3, 112, 192, false), (3, 192, 192, true), (3, 192, 192, true), (3, 192, 192, true), (3, 192, 192, true),
    (1, 304, 112, false), (3, 112, 112, true), (3, 112, 112, true),
    (1, 160, 64, false), (3, 64, 64, true), (1, 64, 112, false), (1, 112, MAPS, false),
];
const MAPS: usize = 77;
static WEIGHTS: &[u8] = include_bytes!(env!("WEIGHTS"));

#[derive(Clone, Copy)]
struct Conv { w: In, bias: In, size: usize, from: usize, to: usize }
static mut NET: [Conv; 21] = [Conv { w: null(), bias: null(), size: 0, from: 0, to: 0 }; 21];

extern "C" { static __heap_base: u8; }
/// The end of the memory in use, and where it lies between two pictures.
static mut TOP: usize = 0;
static mut KEPT: usize = 0;

unsafe fn alloc(n: usize) -> Out {
    let at = (TOP + 63) & !63;
    TOP = at + n * 4;
    let need = TOP.div_ceil(65536);
    let have = memory_size(0);
    if need > have && memory_grow(0, need - have) == usize::MAX { unreachable() }
    at as Out
}

#[inline(always)]
unsafe fn load(p: In) -> v128 { v128_load(p as _) }
#[inline(always)]
unsafe fn store(p: Out, v: v128) { v128_store(p as _, v) }
#[inline(always)]
fn add(a: v128, b: v128) -> v128 { f32x4_add(a, b) }
#[inline(always)]
fn sub(a: v128, b: v128) -> v128 { f32x4_sub(a, b) }
/// a * k + b
#[inline(always)]
fn mad(a: v128, k: f32, b: v128) -> v128 { add(f32x4_mul(a, f32x4_splat(k)), b) }
#[inline(always)]
fn relu(v: v128) -> v128 { f32x4_pmax(f32x4_splat(0.0), v) }

/// Rows worked on at once, as many as the registers of x86 hold.
const ROWS: usize = 4;

/// out[ROWS][8] = a[ROWS][k] * w[k][8] + bias
#[inline(never)]
unsafe fn kernel<const M: usize>(k: usize, a: In, w: In, bias: In, out: Out, to: usize, act: bool) {
    let mut sum = [[if bias.is_null() { f32x4_splat(0.0) } else { load(bias) }, if bias.is_null() { f32x4_splat(0.0) } else { load(bias.add(4)) }]; M];
    for i in 0..k {
        let (w0, w1) = (load(w.add(i * 8)), load(w.add(i * 8 + 4)));
        for m in 0..M {
            let x = v128_load32_splat(a.add(m * k + i) as _);
            sum[m] = [add(sum[m][0], f32x4_mul(x, w0)), add(sum[m][1], f32x4_mul(x, w1))];
        }
    }
    for m in 0..M { for j in 0..2 { store(out.add(m * to + j * 4), if act { relu(sum[m][j]) } else { sum[m][j] }); } }
}

/// out[n][to] = a[n][k] * w + bias, where w lies as [to / 8][depth][8] and k <= depth.
unsafe fn multiply(n: usize, k: usize, to: usize, a: In, w: In, depth: usize, bias: In, out: Out, act: bool) {
    // Few rows at a time stay in the first cache.
    for start in (0..n).step_by(ROWS * 4) {
        let end = n.min(start + ROWS * 4);
        for q in (0..to).step_by(8) {
            let (w, bias) = (w.add(q * depth), if bias.is_null() { bias } else { bias.add(q) });
            let mut i = start;
            while i + ROWS <= end { kernel::<ROWS>(k, a.add(i * k), w, bias, out.add(i * to + q), to, act); i += ROWS; }
            while i < end { kernel::<1>(k, a.add(i * k), w, bias, out.add(i * to + q), to, act); i += 1; }
        }
    }
}

/// A copy with `r` zeros on every side.
unsafe fn pad(x: In, h: usize, w: usize, c: usize, r: usize) -> Out {
    let out = alloc((h + 2 * r) * (w + 2 * r) * c);
    write_bytes(out, 0, (h + 2 * r) * (w + 2 * r) * c);
    for y in 0..h { copy_nonoverlapping(x.add(y * w * c), out.add(((y + r) * (w + 2 * r) + r) * c), w * c); }
    out
}

#[inline(always)]
fn forward([a, b, c, d, e, f]: [v128; 6]) -> [v128; 6] {
    let (p, q) = (mad(c, -4.0, e), mad(b, -4.0, d));
    let (r, s) = (sub(e, c), sub(d, b));
    [mad(a, 4.0, mad(c, -5.0, e)), add(p, q), sub(p, q), mad(s, 2.0, r), mad(s, -2.0, r), mad(b, 4.0, mad(d, -5.0, f))]
}
#[inline(always)]
fn backward([a, b, c, d, e, f]: [v128; 6]) -> [v128; 4] {
    let (p, q, r, s) = (add(b, c), sub(b, c), add(d, e), sub(d, e));
    [add(a, add(p, r)), mad(s, 2.0, q), mad(r, 4.0, p), add(f, mad(s, 8.0, q))]
}
const KERNEL: [[f32; 3]; 6] = [[1. / 4., 0., 0.], [-1. / 6., -1. / 6., -1. / 6.], [-1. / 6., 1. / 6., -1. / 6.], [1. / 24., 1. / 12., 1. / 6.], [1. / 24., -1. / 12., 1. / 6.], [0., 0., 1.]];

/// Tiles of 4x4 worked on at once.
const TILES: usize = 48;

/// relu(3x3 convolution of x) + skip, for sides that 4 divides.
unsafe fn same(l: Conv, x: In, h: usize, w: usize, skip: In) -> In {
    let (from, to) = (l.from, l.to);
    let out = alloc(h * w * to);
    let top = TOP;
    let (x, wide) = (pad(x, h, w, from, 1), w + 2);
    let (a, b) = (alloc(36 * TILES * from), alloc(36 * TILES * to));
    let tiles = h * w / 16;
    for start in (0..tiles).step_by(TILES) {
        let n = TILES.min(tiles - start);
        let corner = |t: usize| ((start + t) / (w / 4) * 4, (start + t) % (w / 4) * 4);
        for t in 0..n {
            let (y, z) = corner(t);
            for c in (0..from).step_by(4) {
                let at = |j: usize, i: usize| load(x.add(((y + j) * wide + z + i) * from + c));
                let rows: [_; 6] = core::array::from_fn(|j| forward(core::array::from_fn(|i| at(j, i))));
                for i in 0..6 {
                    let column = forward(core::array::from_fn(|j| rows[j][i]));
                    for j in 0..6 { store(a.add(((j * 6 + i) * TILES + t) * from + c), column[j]); }
                }
            }
        }
        for f in 0..36 { multiply(n, from, to, a.add(f * TILES * from), l.w.add(f * from * to), from, null(), b.add(f * TILES * to), false); }
        for t in 0..n {
            let (y, z) = corner(t);
            for c in (0..to).step_by(4) {
                let at = |j: usize, i: usize| load(b.add(((j * 6 + i) * TILES + t) * to + c));
                let rows: [_; 6] = core::array::from_fn(|j| backward(core::array::from_fn(|i| at(j, i))));
                for i in 0..4 {
                    let column = backward(core::array::from_fn(|j| rows[j][i]));
                    for j in 0..4 {
                        let o = ((y + j) * w + z + i) * to + c;
                        let v = relu(add(column[j], load(l.bias.add(c))));
                        store(out.add(o), if skip.is_null() { v } else { add(v, load(skip.add(o))) });
                    }
                }
            }
        }
    }
    TOP = top;
    out
}

unsafe fn block(i: usize, x: In, h: usize, w: usize) -> In {
    same(NET[i + 1], same(NET[i], x, h, w, null()), h, w, x)
}

/// relu(convolution of x with stride 2)
unsafe fn half(i: usize, x: In, h: usize, w: usize) -> In {
    let l = NET[i];
    let out = alloc(h * w / 4 * l.to);
    let top = TOP;
    let (line, wide) = (l.size * l.from, w + l.size / 2 * 2);
    let x = pad(x, h, w, l.from, l.size / 2);
    let k = l.size * line;
    let rows = alloc(w / 2 * k);
    for y in 0..h / 2 {
        for z in 0..w / 2 { for j in 0..l.size { for c in 0..line { *rows.add(z * k + j * line + c) = *x.add(((y * 2 + j) * wide + z * 2) * l.from + c); } } }
        multiply(w / 2, k, l.to, rows, l.w, k, l.bias, out.add(y * w / 2 * l.to), true);
    }
    TOP = top;
    out
}

unsafe fn point(i: usize, x: In, n: usize, act: bool) -> In {
    let l = NET[i];
    let out = alloc(n * l.to);
    multiply(n, l.from, l.to, x, l.w, l.from, l.bias, out, act);
    out
}

/// relu(1x1 convolution of [low enlarged twice, high]), with the share of low worked out before enlarging.
unsafe fn merge(i: usize, low: In, high: In, h: usize, w: usize) -> In {
    let l = NET[i];
    let other = l.from - if i == 14 { 192 } else { 112 };
    let k = l.from - other;
    let (small, out) = (alloc(h * w / 4 * l.to), alloc(h * w * l.to));
    multiply(h * w / 4, k, l.to, low, l.w, l.from, null(), small, false);
    multiply(h * w, other, l.to, high, l.w.add(k * 8), l.from, l.bias, out, false);
    for y in 0..h { for x in 0..w { for c in (0..l.to).step_by(4) {
        let o = out.add((y * w + x) * l.to + c);
        store(o, relu(add(load(o), load(small.add((y / 2 * (w / 2) + x / 2) * l.to + c)))));
    } } }
    out
}

/// The next `n` weights, which the model keeps in half precision unless they are few.
unsafe fn read(from: &mut usize, n: usize) -> Out {
    let out = alloc(n);
    let p = WEIGHTS.as_ptr().add(*from);
    for i in 0..n {
        *out.add(i) = if n < 64 { (p as In).add(i).read_unaligned() } else {
            let v = (p as *const u16).add(i).read_unaligned() as u32;
            // Shifted into place, the exponent is short by 112.
            f32::from_bits((v & 0x7fff) << 13) * f32::from_bits(239 << 23) * if v >> 15 == 0 { 1.0 } else { -1.0 }
        };
    }
    *from += n * if n < 64 { 4 } else { 2 };
    out
}

unsafe fn prepare() {
    TOP = &__heap_base as *const u8 as usize;
    let mut at = 0;
    for (l, (size, from, to, tiled)) in LAYERS.into_iter().enumerate() {
        let (full, area) = (to.next_multiple_of(8), size * size);
        let (bias, w) = (alloc(full), alloc(full * from * if tiled { 36 } else { area }));
        let top = TOP;
        let (raw, b) = (read(&mut at, area * from * to), read(&mut at, to));
        write_bytes(bias, 0, full);
        write_bytes(w, 0, if tiled { 0 } else { full * from * area });
        copy_nonoverlapping(b, bias, to);
        for o in 0..to { for i in 0..from {
            let k = raw.add((o * from + i) * area);
            if tiled {
                for f in 0..36 {
                    let mut sum = 0.0;
                    for j in 0..9 { sum += KERNEL[f / 6][j / 3] * KERNEL[f % 6][j % 3] * *k.add(j); }
                    *w.add((f * to + o / 8 * 8) * from + i * 8 + o % 8) = sum;
                }
            } else {
                for j in 0..area { *w.add((o / 8 * area * from + j * from + i) * 8 + o % 8) = *k.add(j); }
            }
        } }
        NET[l] = Conv { w, bias, size, from, to: full };
        TOP = top;
    }
    assert!(at == WEIGHTS.len());
    KEPT = TOP;
}

/// Room for a grey picture.
#[no_mangle]
pub unsafe extern "C" fn input(h: usize, w: usize) -> Out {
    assert!(h % 64 == 0 && w % 64 == 0);
    if KEPT == 0 { prepare(); }
    TOP = KEPT;
    alloc(h * w)
}

/// Turns the picture into maps, [map][row][column], a quarter as wide and high.
#[no_mangle]
pub unsafe extern "C" fn run(x: Out, h: usize, w: usize) -> In {
    for i in 0..h * w { *x.add(i) = *x.add(i) / 127.5 - 1.0; }
    let x = half(1, half(0, x, h, w), h / 2, w / 2);
    let fine = block(2, x, h / 4, w / 4);
    let x = half(4, fine, h / 4, w / 4);
    let middle = block(7, block(5, x, h / 8, w / 8), h / 8, w / 8);
    let x = half(9, middle, h / 8, w / 8);
    let x = block(12, block(10, x, h / 16, w / 16), h / 16, w / 16);
    let x = block(15, merge(14, x, middle, h / 8, w / 8), h / 8, w / 8);
    let x = same(NET[18], merge(17, x, fine, h / 4, w / 4), h / 4, w / 4, null());
    let n = h * w / 16;
    let x = point(20, point(19, x, n, true), n, false);
    let out = alloc(MAPS * n);
    for i in 0..n { for c in 0..MAPS { *out.add(c * n + i) = *x.add(i * MAPS.next_multiple_of(8) + c); } }
    out
}
