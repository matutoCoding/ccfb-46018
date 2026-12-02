// three.js 视口封装：所有页面共用的 3D 场景。
// 负责渲染核心 MeshData / 切分块、焊缝线、切割平面、保护区、吊点、加厚笔刷，
// 提供射线拾取、相机取景、爆炸/拼装偏移与资源销毁。

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { BlockMesh, CutLoop } from '../core/cutter';
import { MeshData } from '../core/mesh';
import { ProtectedZone } from '../core/generatePortrait';
import { Plane, Vec3 } from '../core/math3d';

export const BLOCK_PALETTE = [
  0x4f8ef7, 0xf59e0b, 0x10b981, 0xef4444, 0x8b5cf6, 0x06b6d4,
  0xec4899, 0x84cc16, 0xf97316, 0x14b8a6, 0x6366f1, 0xa3a30a,
  0xe11d48, 0x0ea5e9, 0x65a30d, 0xd946ef, 0x0891b2, 0xca8a04,
  0x7c3aed, 0xdc2626, 0x059669, 0x2563eb, 0xc026d3, 0x92400e
];

export interface PickHit {
  point: Vec3;
  object: THREE.Object3D;
  blockId?: number;
  faceNormal?: Vec3;
}

export interface LiftMarker {
  pos: Vec3;
  label?: string;
  selected?: boolean;
}

function geometryFromMesh(m: MeshData): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(m.positions.length);
  for (let i = 0; i < m.positions.length; i++) pos[i] = m.positions[i];
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  if (m.indices) {
    geo.setIndex(new THREE.BufferAttribute(new Uint32Array(m.indices), 1));
  }
  geo.computeVertexNormals();
  return geo;
}

function makeLabelSprite(text: string, color = '#facc15'): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 256; canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'rgba(11,18,32,0.85)';
  const r = 18;
  ctx.beginPath();
  ctx.roundRect(4, 12, 248, 72, r);
  ctx.fill();
  ctx.strokeStyle = color; ctx.lineWidth = 3; ctx.stroke();
  ctx.fillStyle = '#ffd9a0';
  ctx.font = 'bold 40px "Microsoft YaHei", Arial';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 50);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true });
  const sp = new THREE.Sprite(mat);
  sp.scale.set(0.9, 0.34, 1);
  sp.renderOrder = 999;
  return sp;
}

export class Viewer {
  container: HTMLElement;
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  canvas: HTMLCanvasElement;
  private raf = 0;
  private ro: ResizeObserver;
  private disposed = false;

  modelGroup = new THREE.Group();
  blocksGroup = new THREE.Group();
  seamsGroup = new THREE.Group();
  planesGroup = new THREE.Group();
  zonesGroup = new THREE.Group();
  markersGroup = new THREE.Group();
  overlayGroup = new THREE.Group();
  private grid: THREE.GridHelper | null = null;
  private brush: THREE.Mesh;

  blockMeshes = new Map<number, THREE.Mesh>();
  private blockMaterials = new Map<number, THREE.MeshStandardMaterial>();
  private sourceMeshObj: THREE.Mesh | null = null;

  raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();

  constructor(container: HTMLElement) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(container.clientWidth || 800, container.clientHeight || 600);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.canvas = this.renderer.domElement;
    this.canvas.style.display = 'block';
    container.appendChild(this.canvas);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xe9edf2);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

    this.camera = new THREE.PerspectiveCamera(45, (container.clientWidth || 800) / (container.clientHeight || 600), 0.01, 300);
    this.camera.position.set(6, 5, 9);

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxDistance = 120;
    this.controls.minDistance = 0.15;
    this.controls.target.set(0, 3.5, 0);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xb8c2d0, 1.0));
    const key = new THREE.DirectionalLight(0xffffff, 1.8);
    key.position.set(6, 12, 8);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0xdfe8ff, 0.6);
    fill.position.set(-8, 5, -6);
    this.scene.add(fill);

    this.scene.add(this.modelGroup, this.blocksGroup, this.seamsGroup, this.planesGroup, this.zonesGroup, this.markersGroup, this.overlayGroup);

    this.brush = new THREE.Mesh(
      new THREE.SphereGeometry(1, 28, 18),
      new THREE.MeshBasicMaterial({ color: 0x0891b2, wireframe: true, transparent: true, opacity: 0.55, depthTest: false })
    );
    this.brush.visible = false;
    this.brush.renderOrder = 50;
    this.scene.add(this.brush);

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);

    const loop = () => {
      if (this.disposed) return;
      this.raf = requestAnimationFrame(loop);
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    };
    loop();
  }

  resize(): void {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (w === 0 || h === 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  setGround(y: number, size = 24, divisions = 48): void {
    if (this.grid) {
      this.scene.remove(this.grid);
      this.grid.geometry.dispose();
      (this.grid.material as THREE.Material).dispose();
    }
    this.grid = new THREE.GridHelper(size, divisions, 0x9fb0c8, 0xd3dbe7);
    this.grid.position.y = y;
    (this.grid.material as THREE.Material).transparent = true;
    (this.grid.material as THREE.Material).opacity = 0.8;
    this.scene.add(this.grid);
  }

  /** 显示单个源网格（导入/生成/放大校形阶段） */
  setSourceMesh(m: MeshData | null, opts: { color?: number; wireframe?: boolean; roughness?: number } = {}): THREE.Mesh | null {
    this.clearGroup(this.modelGroup);
    this.sourceMeshObj = null;
    if (!m) return null;
    const geo = geometryFromMesh(m);
    const mat = new THREE.MeshStandardMaterial({
      color: opts.color ?? 0xc9a06b,
      roughness: opts.roughness ?? 0.82,
      metalness: 0.05,
      side: THREE.DoubleSide,
      wireframe: opts.wireframe ?? false
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'source-model';
    this.modelGroup.add(mesh);
    this.sourceMeshObj = mesh;
    return mesh;
  }

  setSourceWireframe(on: boolean): void {
    if (this.sourceMeshObj) (this.sourceMeshObj.material as THREE.MeshStandardMaterial).wireframe = on;
  }

  /** 源网格位置被形变后，同步 GPU 缓冲并重算法线 */
  syncSourceGeometry(m: MeshData): void {
    const mesh = this.sourceMeshObj;
    if (!mesh) return;
    const attr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    for (let i = 0; i < m.positions.length; i++) arr[i] = m.positions[i];
    attr.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
  }

  /** 显示切分块；colorMode: palette 按块配色 / status 按运输状态 / 自定义 Map */
  setBlocks(
    blocks: BlockMesh[],
    opts: { colorMode?: 'palette' | 'status'; statusMap?: Map<number, 'ok' | 'over'>; selected?: number | null; explode?: number } = {}
  ): void {
    this.currentBlocks = blocks;
    this.clearGroup(this.blocksGroup);
    this.blockMeshes.clear();
    this.blockMaterials.clear();
    for (const b of blocks) {
      const geo = geometryFromMesh(b.mesh);
      let color = BLOCK_PALETTE[b.id % BLOCK_PALETTE.length];
      if (opts.colorMode === 'status') {
        const st = opts.statusMap?.get(b.id);
        color = st === 'over' ? 0xef4444 : 0x4f8ef7;
      }
      const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.72, metalness: 0.08, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.userData.blockId = b.id;
      mesh.name = b.name;
      this.blocksGroup.add(mesh);
      this.blockMeshes.set(b.id, mesh);
      this.blockMaterials.set(b.id, mat);
      if (opts.selected === b.id) this.highlightBlock(b.id, true);
    }
    if (opts.explode) this.setExplode(opts.explode);
  }

  highlightBlock(id: number | null, on: boolean): void {
    for (const [bid, mat] of this.blockMaterials) {
      if (id === null) { mat.emissive.setHex(0x000000); mat.opacity = 1; mat.transparent = false; }
      else if (bid === id) { mat.emissive.setHex(0x332200); }
      else { mat.emissive.setHex(0x000000); }
    }
    const m = id !== null ? this.blockMeshes.get(id) : null;
    if (m) { m.scale.setScalar(1.012); }
    for (const [bid, mesh] of this.blockMeshes) if (bid !== id) mesh.scale.setScalar(1);
  }

  /** 倒扣叠加：flags 为每三角标记（1 一般倒扣红，2 深倒扣橙红） */
  setUndercutOverlay(blockId: number | null, flags?: Uint8Array): void {
    this.clearGroup(this.overlayGroup);
    if (blockId === null || !flags) return;
    const bm = this.blockMeshes.get(blockId);
    const block = this.currentBlocks?.find((b) => b.id === blockId);
    if (!bm || !block) return;
    const m = block.mesh;
    const p = m.positions as ArrayLike<number>;
    const nt = m.indices ? m.indices.length / 3 : p.length / 9;
    const red: number[] = [];
    const deep: number[] = [];
    for (let t = 0; t < nt; t++) {
      const f = flags[t];
      if (!f) continue;
      let oa: number, ob: number, oc: number;
      if (m.indices) { oa = m.indices[t * 3] * 3; ob = m.indices[t * 3 + 1] * 3; oc = m.indices[t * 3 + 2] * 3; }
      else { oa = t * 9; ob = t * 9 + 3; oc = t * 9 + 6; }
      const arr = f === 2 ? deep : red;
      arr.push(p[oa], p[oa + 1], p[oa + 2], p[ob], p[ob + 1], p[ob + 2], p[oc], p[oc + 1], p[oc + 2]);
    }
    const make = (data: number[], color: number, opacity: number) => {
      if (!data.length) return;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(data, 3));
      const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthTest: true }));
      this.overlayGroup.add(mesh);
    };
    make(red, 0xef4444, 0.55);
    make(deep, 0x7f1d1d, 0.8);
  }
  private currentBlocks: BlockMesh[] | null = null;

  /** 焊缝线：seams[planeIndex] 为该平面的环数组；colors 与平面平行 */
  setSeams(seams: CutLoop[][], colors?: number[]): void {
    this.clearGroup(this.seamsGroup);
    seams.forEach((loops, pi) => {
      const color = colors?.[pi] ?? BLOCK_PALETTE[pi % BLOCK_PALETTE.length];
      for (const loop of loops) {
        if (loop.points.length < 2) continue;
        const pts = loop.points.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
        const geo = new THREE.BufferGeometry().setFromPoints(pts);
        const line = new THREE.LineLoop(geo, new THREE.LineBasicMaterial({ color, linewidth: 2 }));
        line.renderOrder = 20;
        this.seamsGroup.add(line);
      }
    });
  }

  /** 单块真实焊缝段（表面-盖面交界边）渲染为 LineSegments */
  setSeamSegments(segments: Array<[Vec3, Vec3]>, color = 0xdc2626): void {
    this.clearGroup(this.seamsGroup);
    if (!segments.length) return;
    const pts: number[] = [];
    for (const [a, b] of segments) pts.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const lines = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color }));
    lines.renderOrder = 25;
    this.seamsGroup.add(lines);
  }

  /** 切割平面可视化 */
  setPlanes(planes: Array<{ plane: Plane; color?: number; label?: string }>, size = 14): void {
    this.clearGroup(this.planesGroup);
    planes.forEach(({ plane, color = 0x2563eb, label }, i) => {
      const n = new THREE.Vector3(plane.n[0], plane.n[1], plane.n[2]).normalize();
      const center = n.clone().multiplyScalar(-plane.d);
      const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      const geo = new THREE.PlaneGeometry(size, size);
      const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.1, side: THREE.DoubleSide, depthWrite: false });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.copy(center);
      mesh.quaternion.copy(quat);
      mesh.userData.planeIndex = i;
      this.planesGroup.add(mesh);
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(geo),
        new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 })
      );
      edges.position.copy(center);
      edges.quaternion.copy(quat);
      this.planesGroup.add(edges);
      if (label) {
        const sp = makeLabelSprite(label, `#${color.toString(16).padStart(6, '0')}`);
        sp.scale.set(1.1, 0.41, 1);
        sp.position.copy(center).add(n.clone().multiplyScalar(0.05));
        this.planesGroup.add(sp);
      }
    });
  }

  /** 保护区可视化（椭球线框 + 关键线） */
  setZones(zones: ProtectedZone[]): void {
    this.clearGroup(this.zonesGroup);
    for (const z of zones) {
      if (z.kind === 'ellipsoid' && z.center && z.radii) {
        const g = new THREE.SphereGeometry(1, 28, 18);
        const m = new THREE.MeshBasicMaterial({ color: 0xf59e0b, wireframe: true, transparent: true, opacity: 0.28 });
        const mesh = new THREE.Mesh(g, m);
        mesh.position.set(z.center[0], z.center[1], z.center[2]);
        mesh.scale.set(z.radii[0], z.radii[1], z.radii[2]);
        this.zonesGroup.add(mesh);
      } else if (z.kind === 'polyline' && z.points && z.points.length > 1) {
        const pts = z.points.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
        const geo = new THREE.BufferGeometry().setFromPoints(pts);
        const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xfbbf24 }));
        line.renderOrder = 25;
        this.zonesGroup.add(line);
        for (const p of z.points) {
          const s = new THREE.Mesh(new THREE.SphereGeometry(0.035, 10, 8), new THREE.MeshBasicMaterial({ color: 0xf59e0b }));
          s.position.set(p[0], p[1], p[2]);
          this.zonesGroup.add(s);
        }
      }
    }
  }

  /** 吊点标记 */
  setLiftPoints(markers: LiftMarker[]): void {
    this.clearGroup(this.markersGroup);
    markers.forEach((mk, i) => {
      const color = mk.selected ? 0xf97316 : 0xfacc15;
      const s = new THREE.Mesh(
        new THREE.SphereGeometry(0.11, 18, 12),
        new THREE.MeshStandardMaterial({ color, emissive: mk.selected ? 0x7c2d12 : 0x854d0e, roughness: 0.4 })
      );
      s.position.set(mk.pos[0], mk.pos[1], mk.pos[2]);
      s.userData.liftIndex = i;
      this.markersGroup.add(s);
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.2, 0.025, 8, 28),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9 })
      );
      ring.position.copy(s.position);
      ring.rotation.x = Math.PI / 2;
      this.markersGroup.add(ring);
      const sp = makeLabelSprite(mk.label ?? `吊${i + 1}`, '#facc15');
      sp.position.copy(s.position).add(new THREE.Vector3(0, 0.45, 0));
      this.markersGroup.add(sp);
    });
  }

  setBrush(pos: Vec3 | null, radius: number): void {
    if (!pos) { this.brush.visible = false; return; }
    this.brush.visible = true;
    this.brush.position.set(pos[0], pos[1], pos[2]);
    this.brush.scale.setScalar(Math.max(0.01, radius));
  }

  /** 爆炸图：所有块沿「块中心-整体中心」径向偏移 t*dist */
  setExplode(t: number, center: Vec3 = [0, 3.5, 0], dist = 1.6): void {
    for (const [id, mesh] of this.blockMeshes) {
      const b = this.currentBlocks?.find((x) => x.id === id);
      if (!b) continue;
      const cx = (b.bbox.min[0] + b.bbox.max[0]) / 2 - center[0];
      const cy = (b.bbox.min[1] + b.bbox.max[1]) / 2 - center[1];
      const cz = (b.bbox.min[2] + b.bbox.max[2]) / 2 - center[2];
      const l = Math.hypot(cx, cy, cz) || 1;
      const k = t * dist;
      mesh.position.set((cx / l) * k, (cy / l) * k * 0.6, (cz / l) * k);
    }
  }

  setBlockOffset(id: number, offset: Vec3 | null): void {
    const m = this.blockMeshes.get(id);
    if (!m) return;
    if (!offset) m.position.set(0, 0, 0);
    else m.position.set(offset[0], offset[1], offset[2]);
  }

  resetBlockOffsets(): void {
    for (const m of this.blockMeshes.values()) m.position.set(0, 0, 0);
  }

  setAutoRotate(on: boolean): void { this.controls.autoRotate = on; this.controls.autoRotateSpeed = 0.8; }

  /** 相机取景到包围盒 */
  frameBox(box: { min: Vec3; max: Vec3 }, dir: Vec3 = [0.55, 0.35, 1], margin = 1.7): void {
    const cx = (box.min[0] + box.max[0]) / 2, cy = (box.min[1] + box.max[1]) / 2, cz = (box.min[2] + box.max[2]) / 2;
    const sx = box.max[0] - box.min[0], sy = box.max[1] - box.min[1], sz = box.max[2] - box.min[2];
    const maxDim = Math.max(sx, sy, sz, 0.5);
    const fov = (this.camera.fov * Math.PI) / 180;
    const dist = (maxDim / 2 / Math.tan(fov / 2)) * margin;
    const d = new THREE.Vector3(dir[0], dir[1], dir[2]).normalize();
    this.controls.target.set(cx, cy, cz);
    this.camera.position.set(cx + d.x * dist, cy + d.y * dist, cz + d.z * dist);
    this.camera.near = Math.max(0.01, dist * 0.01);
    this.camera.far = dist * 20;
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  /** 射线拾取；默认检测 blocksGroup + modelGroup + markersGroup */
  raycastFromEvent(ev: PointerEvent | MouseEvent, objects?: THREE.Object3D[]): PickHit | null {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const targets = objects ?? [this.blocksGroup, this.modelGroup, this.markersGroup, this.planesGroup];
    const hits = this.raycaster.intersectObjects(targets, true);
    for (const h of hits) {
      // 跳过辅助线/标签/透明平面辅助
      const o = h.object as THREE.Object3D;
      if ((o as THREE.Sprite).isSprite) continue;
      if (o.type === 'Line' || o.type === 'LineLoop' || o.type === 'LineSegments') continue;
      const meshObj = o as THREE.Mesh;
      const mat = meshObj.material as THREE.Material | THREE.Material[] | undefined;
      const firstMat = Array.isArray(mat) ? mat[0] : mat;
      if (firstMat && (firstMat as THREE.MeshBasicMaterial).transparent && (firstMat as THREE.MeshBasicMaterial).opacity === 0.1) continue;
      let blockId: number | undefined;
      let cur: THREE.Object3D | null = h.object;
      while (cur) {
        if (typeof cur.userData.blockId === 'number') { blockId = cur.userData.blockId; break; }
        cur = cur.parent;
      }
      const normal = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : undefined;
      return {
        point: [h.point.x, h.point.y, h.point.z],
        object: h.object,
        blockId,
        faceNormal: normal ? [normal.x, normal.y, normal.z] : undefined
      };
    }
    return null;
  }

  private clearGroup(g: THREE.Group): void {
    while (g.children.length) {
      const c = g.children.pop()!;
      c.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const mat = (mesh as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      });
    }
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.controls.dispose();
    for (const g of [this.modelGroup, this.blocksGroup, this.seamsGroup, this.planesGroup, this.zonesGroup, this.markersGroup, this.overlayGroup]) {
      this.clearGroup(g);
    }
    this.renderer.dispose();
    this.canvas.remove();
  }
}
