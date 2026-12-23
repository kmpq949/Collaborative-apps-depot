// Inner loop of widefield Richardson-Lucy, compiled to WebAssembly and embedded in js/rl-wasm.js.
// Two real tiles travel as the real and imaginary parts of one transform; the blur is symmetric, so its transform (ot) is real.
// Build: see build.sh
typedef float v4 __attribute__((vector_size(16), aligned(4)));
#define EX(n) __attribute__((export_name(#n)))
static void lines(float *re, float *im, int n, int st, int m, int inv, const float *c, const float *s, const unsigned *rv) {
  for (int i = 0; i < n; i++) { int j = rv[i]; if (j > i) { float *a = re + (long)i * st, *b = re + (long)j * st, *p = im + (long)i * st, *q = im + (long)j * st; for (int x = 0; x < m; x++) { float t = a[x]; a[x] = b[x]; b[x] = t; t = p[x]; p[x] = q[x]; q[x] = t; } } }
  for (int L = 2; L <= n; L <<= 1) { int H = L >> 1, k = n / L; for (int a = 0; a < n; a += L) for (int b = 0; b < H; b++) {
    float wr = c[b * k], wi = inv ? -s[b * k] : s[b * k]; float *A = re + (long)(a + b) * st, *B = im + (long)(a + b) * st, *C = A + (long)H * st, *D = B + (long)H * st;
    v4 r = {wr, wr, wr, wr}, w = {wi, wi, wi, wi};
    for (int x = 0; x < m; x += 4) { v4 cr = *(v4 *)(C + x), ci = *(v4 *)(D + x), ar = *(v4 *)(A + x), ai = *(v4 *)(B + x), ur = cr * r - ci * w, ui = cr * w + ci * r; *(v4 *)(C + x) = ar - ur; *(v4 *)(D + x) = ai - ui; *(v4 *)(A + x) = ar + ur; *(v4 *)(B + x) = ai + ui; } } }
}
static void turn(float *p, int w) { for (int by = 0; by < w; by += 16) for (int bx = by; bx < w; bx += 16) for (int y = by; y < by + 16; y++) for (int x = bx == by ? y + 1 : bx; x < bx + 16; x++) { float t = p[y * w + x]; p[y * w + x] = p[x * w + y]; p[x * w + y] = t; } }
static void fill(float *p, long n, float v) { for (long i = 0; i < n; i++) p[i] = v; }
// tw: cos, sin for w then cos, sin for d; rv: bit reversal for w then d
EX(fft) void fft(float *re, float *im, int w, int d, int inv, const float *tw, const unsigned *rv) {
  long ww = (long)w * w; const float *cd = tw + w, *sd = cd + d / 2; const unsigned *rd = rv + w;
  // Left turned on its side afterwards: the blur is stored the same way, and the return trip turns it back.
  if (!inv) for (int z = 0; z < d; z++) { float *r = re + z * ww, *i = im + z * ww; lines(r, i, w, w, w, 0, tw, tw + w / 2, rv); turn(r, w); turn(i, w); lines(r, i, w, w, w, 0, tw, tw + w / 2, rv); }
  for (int y = 0; y < w; y++) lines(re + y * w, im + y * w, d, ww, w, inv, cd, sd, rd);
  if (inv) for (int z = 0; z < d; z++) { float *r = re + z * ww, *i = im + z * ww; lines(r, i, w, w, w, 1, tw, tw + w / 2, rv); turn(r, w); turn(i, w); lines(r, i, w, w, w, 1, tw, tw + w / 2, rv); }
}
EX(conv) void conv(float *a, float *b, const float *ot, int w, int d, const float *tw, const unsigned *rv) { long N = (long)w * w * d; float k = 1.0f / N; fft(a, b, w, d, 0, tw, rv); for (long i = 0; i < N; i++) { float o = ot[i] * k; a[i] *= o; b[i] *= o; } fft(a, b, w, d, 1, tw, rv); }
EX(run) void run(const float *y1, const float *y2, float *x1, float *x2, const float *nr, float *a, float *b, const float *ot, int w, int planes, int d, int iters, float e, const float *tw, const unsigned *rv) {
  long M = (long)w * w * planes, N = (long)w * w * d;
  for (int k = 0; k < iters; k++) {
    for (long i = 0; i < M; i++) { a[i] = x1[i]; b[i] = x2[i]; } fill(a + M, N - M, 0); fill(b + M, N - M, 0); conv(a, b, ot, w, d, tw, rv);
    for (long i = 0; i < M; i++) { a[i] = y1[i] / ((a[i] > 0 ? a[i] : 0) + e); b[i] = y2[i] / ((b[i] > 0 ? b[i] : 0) + e); } fill(a + M, N - M, 0); fill(b + M, N - M, 0); conv(a, b, ot, w, d, tw, rv);
    for (long i = 0; i < M; i++) { x1[i] *= (a[i] > 0 ? a[i] : 0) / nr[i]; x2[i] *= (b[i] > 0 ? b[i] : 0) / nr[i]; }
  }
}
