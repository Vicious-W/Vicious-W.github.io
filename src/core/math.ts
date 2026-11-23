// Minimal 3D vector and matrix math utilities (column-major for WebGL2).

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number]; // [x, y, z, w]
export type Mat4 = Float32Array;

export function vec3(x = 0, y = 0, z = 0): Vec3 {
  return [x, y, z];
}

export function add3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scale3(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

export function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function len3(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

export function normalize3(a: Vec3): Vec3 {
  const l = len3(a);
  if (l < 1e-8) return [0, 0, -1];
  return [a[0] / l, a[1] / l, a[2] / l];
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function damp(current: number, target: number, lambda: number, dt: number): number {
  return lerp(current, target, 1 - Math.exp(-lambda * dt));
}

export function wrapAngle(a: number): number {
  let r = a % (Math.PI * 2);
  if (r > Math.PI) r -= Math.PI * 2;
  if (r < -Math.PI) r += Math.PI * 2;
  return r;
}

export function dampAngle(current: number, target: number, lambda: number, dt: number): number {
  const delta = wrapAngle(target - current);
  return current + delta * (1 - Math.exp(-lambda * dt));
}

export function mat4Identity(): Mat4 {
  const m = new Float32Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  return m;
}

export function mat4Perspective(fovYRad: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1.0 / Math.tan(fovYRad * 0.5);
  const nf = 1.0 / (near - far);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) * nf;
  m[11] = -1;
  m[14] = 2 * far * near * nf;
  return m;
}

export function mat4FromBasis(right: Vec3, up: Vec3, forward: Vec3, eye: Vec3): Mat4 {
  // Forward points into the scene (-Z in camera space).
  const bx = -forward[0];
  const by = -forward[1];
  const bz = -forward[2];
  const m = new Float32Array(16);
  m[0] = right[0];
  m[1] = up[0];
  m[2] = bx;
  m[3] = 0;

  m[4] = right[1];
  m[5] = up[1];
  m[6] = by;
  m[7] = 0;

  m[8] = right[2];
  m[9] = up[2];
  m[10] = bz;
  m[11] = 0;

  m[12] = -dot3(right, eye);
  m[13] = -dot3(up, eye);
  m[14] = -(bx * eye[0] + by * eye[1] + bz * eye[2]);
  m[15] = 1;
  return m;
}

export function mat4Multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4 + 0];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4 + 0] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

export function buildCameraBasis(yaw: number, pitch: number, roll: number): {
  right: Vec3;
  up: Vec3;
  forward: Vec3;
} {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  const forward: Vec3 = [sy * cp, sp, -cy * cp];
  const worldUp: Vec3 = [0, 1, 0];
  let right = normalize3(cross3(forward, worldUp));
  let up = normalize3(cross3(right, forward));

  if (Math.abs(roll) > 1e-5) {
    const cr = Math.cos(roll);
    const sr = Math.sin(roll);
    const r2 = add3(scale3(right, cr), scale3(up, sr));
    const u2 = add3(scale3(up, cr), scale3(right, -sr));
    right = normalize3(r2);
    up = normalize3(u2);
  }
  return { right, up, forward };
}

// ---------------------------------------------------------------------------
// Unit Quaternion utilities for gimbal-lock-free 6-DOF craft orientation
// ---------------------------------------------------------------------------

export function quatIdentity(): Quat {
  return [0, 0, 0, 1];
}

export function quatNormalize(q: Quat): Quat {
  const len = Math.hypot(q[0], q[1], q[2], q[3]);
  if (len < 1e-8) return [0, 0, 0, 1];
  const inv = 1 / len;
  return [q[0] * inv, q[1] * inv, q[2] * inv, q[3] * inv];
}

export function quatMultiply(a: Quat, b: Quat): Quat {
  const ax = a[0], ay = a[1], az = a[2], aw = a[3];
  const bx = b[0], by = b[1], bz = b[2], bw = b[3];
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function quatFromAxisAngle(axis: Vec3, rad: number): Quat {
  const n = normalize3(axis);
  const half = rad * 0.5;
  const s = Math.sin(half);
  return [n[0] * s, n[1] * s, n[2] * s, Math.cos(half)];
}

export function quatRotateVec3(q: Quat, v: Vec3): Vec3 {
  const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
  const vx = v[0], vy = v[1], vz = v[2];
  // t = 2 * cross(q.xyz, v)
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

export function quatToBasis(q: Quat): { right: Vec3; up: Vec3; forward: Vec3 } {
  const right = normalize3(quatRotateVec3(q, [1, 0, 0]));
  const up = normalize3(quatRotateVec3(q, [0, 1, 0]));
  const forward = normalize3(quatRotateVec3(q, [0, 0, -1]));
  return { right, up, forward };
}

export function quatFromBasis(right: Vec3, up: Vec3, forward: Vec3): Quat {
  // Columns of rotation matrix M are [right, up, -forward]
  const m00 = right[0], m01 = up[0], m02 = -forward[0];
  const m10 = right[1], m11 = up[1], m12 = -forward[1];
  const m20 = right[2], m21 = up[2], m22 = -forward[2];

  const trace = m00 + m11 + m22;
  let x: number, y: number, z: number, w: number;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1.0);
    w = 0.25 / s;
    x = (m21 - m12) * s;
    y = (m02 - m20) * s;
    z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2.0 * Math.sqrt(Math.max(1e-8, 1.0 + m00 - m11 - m22));
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2.0 * Math.sqrt(Math.max(1e-8, 1.0 + m11 - m00 - m22));
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = 2.0 * Math.sqrt(Math.max(1e-8, 1.0 + m22 - m00 - m11));
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  return quatNormalize([x, y, z, w]);
}

export function quatLookAt(forwardDir: Vec3, upHint: Vec3 = [0, 1, 0]): Quat {
  const f = normalize3(forwardDir);
  let r = cross3(f, upHint);
  if (len3(r) < 1e-4) {
    // Fallback when looking nearly parallel to upHint
    r = cross3(f, [0, 0, -1]);
    if (len3(r) < 1e-4) r = [1, 0, 0];
  }
  const right = normalize3(r);
  const up = normalize3(cross3(right, f));
  return quatFromBasis(right, up, f);
}

export function quatSlerp(a: Quat, b: Quat, t: number): Quat {
  const u = clamp(t, 0, 1);
  let bx = b[0], by = b[1], bz = b[2], bw = b[3];
  let cosHalf = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (cosHalf < 0) {
    cosHalf = -cosHalf;
    bx = -bx; by = -by; bz = -bz; bw = -bw;
  }
  if (cosHalf > 0.9995) {
    return quatNormalize([
      lerp(a[0], bx, u),
      lerp(a[1], by, u),
      lerp(a[2], bz, u),
      lerp(a[3], bw, u),
    ]);
  }
  const halfTheta = Math.acos(clamp(cosHalf, -1, 1));
  const sinHalf = Math.sin(halfTheta);
  const wA = Math.sin((1 - u) * halfTheta) / sinHalf;
  const wB = Math.sin(u * halfTheta) / sinHalf;
  return quatNormalize([
    a[0] * wA + bx * wB,
    a[1] * wA + by * wB,
    a[2] * wA + bz * wB,
    a[3] * wA + bw * wB,
  ]);
}
