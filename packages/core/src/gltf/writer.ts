// glTF 2.0 binary (.glb) writer: the building blocks (buffers, accessors,
// textures, materials, meshes, nodes, skins, morph targets, animations),
// nothing Unity-specific.
// Not a port: AssetStudio exports models as FBX, so it follows the Khronos
// glTF 2.0 specification. Feature packages decide what goes in (plan
// revision 2026-11-08d); unity-asset-reader-mesh's meshToGltf is built on it.

import { UnsupportedError } from "../errors.js";

/**
 * WHATWG `TextEncoder`, declared here because the package compiles with
 * `lib: ["ES2020"]` and no DOM or node types (R4). It is a platform global in
 * browsers, workers, Deno and Node >= 11.
 */
declare const TextEncoder: { new (): { encode(input?: string): Uint8Array } };

// Buffer view targets (glTF 2.0 spec, bufferView.target).
const TARGETS = { ARRAY_BUFFER: 34962, ELEMENT_ARRAY_BUFFER: 34963 } as const;

// Components per element of each accessor type.
const WIDTHS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 } as const;

// Component types (glTF 2.0 spec, accessor.componentType).
const FLOAT = 5126;
const BYTE = 5120;
const UNSIGNED_BYTE = 5121;
const SHORT = 5122;
const UNSIGNED_SHORT = 5123;
const UNSIGNED_INT = 5125;

/** The accessors a vertex attribute takes: FLOAT, or normalized integers of these types. */
interface VertexFormat {
  types: GltfAccessorType[];
  normalized?: number[];
}

// The attributes glTF knows besides JOINTS_n, a `_0` standing for every `_n`
// (glTF 2.0 spec, Meshes).
const ATTRIBUTES = new Map<string, VertexFormat>([
  ["POSITION", { types: ["VEC3"] }],
  ["NORMAL", { types: ["VEC3"] }],
  ["TANGENT", { types: ["VEC4"] }],
  ["TEXCOORD_0", { types: ["VEC2"], normalized: [UNSIGNED_BYTE, UNSIGNED_SHORT] }],
  ["COLOR_0", { types: ["VEC3", "VEC4"], normalized: [UNSIGNED_BYTE, UNSIGNED_SHORT] }],
  ["WEIGHTS_0", { types: ["VEC4"], normalized: [UNSIGNED_BYTE, UNSIGNED_SHORT] }],
]);

// Those of a morph target (glTF 2.0 spec, Morph Targets): a tangent's delta has
// no handedness, and the deltas of UVs and colors can be negative.
const ANY_NORMALIZED = [BYTE, UNSIGNED_BYTE, SHORT, UNSIGNED_SHORT];
const DELTAS = new Map<string, VertexFormat>([
  ["POSITION", { types: ["VEC3"] }],
  ["NORMAL", { types: ["VEC3"] }],
  ["TANGENT", { types: ["VEC3"] }],
  ["TEXCOORD_0", { types: ["VEC2"], normalized: ANY_NORMALIZED }],
  ["COLOR_0", { types: ["VEC3", "VEC4"], normalized: ANY_NORMALIZED }],
]);

// The output type of each animation channel path (glTF 2.0 spec, Animations).
const PATH_TYPES = {
  translation: "VEC3",
  rotation: "VEC4",
  scale: "VEC3",
  weights: "SCALAR",
} as const;

// The GLB container (glTF 2.0 spec, GLB File Format): "glTF", version 2, chunks "JSON" and "BIN\0".
const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

// How every PNG file starts: the signature, then the length (13) and type of
// its first chunk, IHDR (PNG specification).
const PNG_START = [
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
];

// Typed arrays hold their components in the host's byte order, glTF in little-endian.
const HOST_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/**
 * The typed arrays an accessor's components can come in; each is one glTF component type.
 *
 * @internal for the feature packages of this repo, not a contract for applications
 */
export type GltfComponentArray =
  Float32Array | Int8Array | Uint8Array | Int16Array | Uint16Array | Uint32Array;

/**
 * An accessor's element type: how many components make one element.
 *
 * @internal for the feature packages of this repo, not a contract for applications
 */
export type GltfAccessorType = "SCALAR" | "VEC2" | "VEC3" | "VEC4" | "MAT4";

/**
 * One accessor for {@link GltfWriter.addAccessor}: its data gets a buffer view of its own.
 *
 * @internal for the feature packages of this repo, not a contract for applications
 */
export interface GltfAccessor {
  /**
   * The components, element after element. The array's class picks the
   * component type: `Float32Array` FLOAT, `Uint32Array` UNSIGNED_INT,
   * `Uint16Array` UNSIGNED_SHORT, `Int16Array` SHORT, `Uint8Array`
   * UNSIGNED_BYTE, `Int8Array` BYTE.
   */
  data: GltfComponentArray;
  type: GltfAccessorType;
  /**
   * The buffer view's `target`: `ARRAY_BUFFER` for vertex attributes and
   * morph target deltas, `ELEMENT_ARRAY_BUFFER` for indices; left out for
   * other data (inverse bind matrices, animation keyframes).
   */
  target?: "ARRAY_BUFFER" | "ELEMENT_ARRAY_BUFFER";
  /**
   * 8- or 16-bit integer components stand for 0 to 1 (or -1 to 1), as
   * `WEIGHTS_0` or `COLOR_0` may.
   */
  normalized?: boolean;
  /**
   * Write the per-component `min` and `max`, which glTF requires of `POSITION`
   * (morph targets included) and of animation sampler inputs;
   * {@link GltfWriter.toGlb} throws when they lack them.
   */
  bounds?: boolean;
}

/**
 * One material for {@link GltfWriter.addMaterial}, of glTF's metallic-roughness
 * model. What is left out has glTF's default: a white base color, `metallicFactor`
 * and roughness 1, opaque, back faces culled.
 *
 * @internal for the feature packages of this repo, not a contract for applications
 */
export interface GltfMaterial {
  name?: string;
  /**
   * Texture index, sampled at `TEXCOORD_0`, which every primitive with the
   * material needs. Its color is sRGB.
   */
  baseColorTexture?: number;
  /** 0 (not a metal) to 1. */
  metallicFactor?: number;
}

/**
 * One primitive of a {@link GltfMesh}, drawn as triangles. Values are accessor
 * indices, but for `material`.
 *
 * @internal for the feature packages of this repo, not a contract for applications
 */
export interface GltfPrimitive {
  /**
   * Semantic (`POSITION`, `NORMAL`, `JOINTS_0`, ...; one of the caller's own
   * starts with `_`) to accessor, one element per vertex each.
   */
  attributes: Record<string, number>;
  /** SCALAR of unsigned integers. */
  indices?: number;
  /** Material index; glTF's default material when left out. */
  material?: number;
  /**
   * Morph targets: semantic (`POSITION`, `NORMAL`, `TANGENT`) to the accessor
   * of its deltas, one per vertex. Left out when there are none.
   */
  targets?: Record<string, number>[];
}

/**
 * One mesh for {@link GltfWriter.addMesh}.
 *
 * @internal for the feature packages of this repo, not a contract for applications
 */
export interface GltfMesh {
  name?: string;
  primitives: GltfPrimitive[];
  /** The morph targets' default weights, one per target of each primitive. */
  weights?: number[];
}

/**
 * One node for {@link GltfWriter.addNode}; its transform is translation, rotation, scale.
 *
 * @internal for the feature packages of this repo, not a contract for applications
 */
export interface GltfNode {
  name?: string;
  /** Mesh index. */
  mesh?: number;
  /** Skin index; the node needs a mesh, whose primitives have `JOINTS_0` and `WEIGHTS_0`. */
  skin?: number;
  /** Node indices, each a child of one node only. Left out when there are none. */
  children?: number[];
  translation?: [number, number, number];
  /** A unit quaternion, x, y, z, w. */
  rotation?: [number, number, number, number];
  scale?: [number, number, number];
  /** Morph target weights overriding the mesh's. */
  weights?: number[];
}

/**
 * One skin for {@link GltfWriter.addSkin}.
 *
 * @internal for the feature packages of this repo, not a contract for applications
 */
export interface GltfSkin {
  name?: string;
  /** Accessor index: a MAT4 per joint, column-major. Identity matrices when left out. */
  inverseBindMatrices?: number;
  /** Node indices, each once; `JOINTS_0` values index into this list. */
  joints: number[];
}

/**
 * One keyframe sampler of a {@link GltfAnimation}. Values are accessor indices.
 *
 * @internal for the feature packages of this repo, not a contract for applications
 */
export interface GltfAnimationSampler {
  /** Keyframe times in seconds: FLOAT SCALAR, strictly increasing, written with `bounds`. */
  input: number;
  /**
   * `LINEAR` (the default) and `STEP` take one output value per keyframe;
   * `CUBICSPLINE` three (in-tangent, value, out-tangent) and at least 2 keyframes.
   */
  interpolation?: "LINEAR" | "STEP" | "CUBICSPLINE";
  /**
   * The values, as many per keyframe as the channel's path takes: one FLOAT
   * VEC3 for translation or scale, one VEC4 for rotation, one SCALAR per
   * morph target of the node's mesh for weights. Rotation and weights may
   * also be normalized 8- or 16-bit integers.
   */
  output: number;
}

/**
 * One animated property of a {@link GltfAnimation}.
 *
 * @internal for the feature packages of this repo, not a contract for applications
 */
export interface GltfAnimationChannel {
  /** Index into the animation's samplers. */
  sampler: number;
  target: { node: number; path: "translation" | "rotation" | "scale" | "weights" };
}

/**
 * One animation for {@link GltfWriter.addAnimation}.
 *
 * @internal for the feature packages of this repo, not a contract for applications
 */
export interface GltfAnimation {
  name?: string;
  channels: GltfAnimationChannel[];
  samplers: GltfAnimationSampler[];
}

interface AccessorJson {
  bufferView: number;
  componentType: number;
  normalized?: true;
  count: number;
  type: GltfAccessorType;
  min?: number[];
  max?: number[];
}

interface BufferViewJson {
  buffer: number;
  byteOffset: number;
  byteLength: number;
  target?: number;
}

/**
 * Builds a binary glTF 2.0 file (`.glb`), one buffer in the file's own binary
 * chunk. Add accessors, textures and materials, then the meshes, skins, nodes
 * and animations that refer to them by the indices the `add` methods return,
 * then the scene's root nodes; {@link GltfWriter.toGlb} checks the references
 * and writes the file. The JSON holds what was added, in the order added, and
 * leaves out what was not. Sync and isomorphic.
 *
 * @example
 * const gltf = new GltfWriter("my-tool");
 * const position = gltf.addAccessor({
 *   data: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
 *   type: "VEC3",
 *   target: "ARRAY_BUFFER",
 *   bounds: true,
 * });
 * const mesh = gltf.addMesh({ primitives: [{ attributes: { POSITION: position } }] });
 * gltf.addScene([gltf.addNode({ name: "triangle", mesh })]);
 * const glb = gltf.toGlb();
 *
 * @internal for the feature packages of this repo, not a contract for applications
 */
export class GltfWriter {
  private readonly generator: string;
  private readonly accessors: AccessorJson[] = [];
  private readonly bufferViews: BufferViewJson[] = [];
  /** Each buffer view's bytes, zero-padded to 4, by the view's index. */
  private readonly chunks: Uint8Array[] = [];
  private byteLength = 0;
  /** Each integer accessor's largest component and where it is. */
  private readonly largest: ({ value: number; at: number } | undefined)[] = [];
  /** The PNG file of each texture, by its buffer view; an image and its texture share one index. */
  private readonly images: { bufferView: number; mimeType: string }[] = [];
  private readonly materials: GltfMaterial[] = [];
  private readonly meshes: GltfMesh[] = [];
  private readonly nodes: GltfNode[] = [];
  private readonly skins: GltfSkin[] = [];
  private readonly animations: GltfAnimation[] = [];
  private readonly scenes: number[][] = [];

  /** @param generator the file's `asset.generator`: what wrote it */
  constructor(generator: string) {
    this.generator = generator;
  }

  /**
   * Append an accessor and its data, in a buffer view of its own starting on
   * a 4-byte boundary, components little-endian.
   *
   * @returns the accessor's index
   * @throws {UnsupportedError} when `data` holds no element or not a whole
   *   number of them, is not one of the {@link GltfComponentArray} classes, or
   *   holds a NaN or infinite float; when `normalized` is set on float or
   *   32-bit components; when an `ARRAY_BUFFER` element is not a multiple of
   *   4 bytes (glTF aligns vertex attributes to 4 bytes, so a VEC3 of 8-bit
   *   or 16-bit components, for one, needs padding this writer does not add)
   */
  addAccessor(accessor: GltfAccessor): number {
    const { data, type } = accessor;
    const width = WIDTHS[type];
    const count = data.length / width;
    if (data.length === 0 || !Number.isInteger(count)) {
      throw new UnsupportedError(
        "glTF accessor size",
        `${data.length} components`,
        `a ${type} accessor needs a whole number of elements, at least one`,
      );
    }
    let componentType: number;
    if (data instanceof Float32Array) {
      componentType = FLOAT;
      for (let i = 0; i < data.length; i++) {
        if (!Number.isFinite(data[i])) {
          throw new UnsupportedError(
            "glTF accessor value",
            String(data[i]),
            `component ${i}: glTF holds finite floats only`,
          );
        }
      }
    } else if (data instanceof Uint32Array) {
      componentType = UNSIGNED_INT;
    } else if (data instanceof Uint16Array) {
      componentType = UNSIGNED_SHORT;
    } else if (data instanceof Int16Array) {
      componentType = SHORT;
    } else if (data instanceof Uint8Array) {
      componentType = UNSIGNED_BYTE;
    } else if (data instanceof Int8Array) {
      componentType = BYTE;
    } else {
      throw new UnsupportedError(
        "glTF accessor data",
        Object.prototype.toString.call(data),
        "glTF takes float32, uint32, (u)int16 or (u)int8 components",
      );
    }
    const size = data.BYTES_PER_ELEMENT;
    if (accessor.normalized && size > 2) {
      throw new UnsupportedError(
        "glTF accessor normalized",
        `${size * 8}-bit components`,
        "only 8- and 16-bit integer components can be normalized",
      );
    }
    if (accessor.target === "ARRAY_BUFFER" && (width * size) % 4 !== 0) {
      throw new UnsupportedError(
        "glTF accessor alignment",
        `${type} of ${size * 8}-bit components, ${width * size} bytes`,
        "an ARRAY_BUFFER element needs a multiple of 4 bytes",
      );
    }

    this.largest[this.accessors.length] = componentType === FLOAT ? undefined : largest(data);
    this.accessors.push({
      bufferView: this.addView(data, accessor.target && TARGETS[accessor.target]),
      componentType,
      normalized: accessor.normalized || undefined,
      count,
      type,
      ...(accessor.bounds && bounds(data, width)),
    });
    return this.accessors.length - 1;
  }

  /**
   * Embed a PNG file as a texture, copied as it is into a buffer view of its
   * own. It has glTF's default sampler: repeated in both directions, filtered
   * as the viewer chooses.
   *
   * @param png the file's bytes; only its first 16 are checked
   * @param where what the error calls it
   * @returns the texture's index
   * @throws {UnsupportedError} when `png` does not start as a PNG file does
   */
  addTexture(png: Uint8Array, where = `glTF texture ${this.images.length}`): number {
    if (!PNG_START.every((byte, i) => png[i] === byte)) {
      const start = Array.from(png.subarray?.(0, 8) ?? [], (b) => b.toString(16).padStart(2, "0"));
      throw new UnsupportedError(
        where,
        start.length > 0 ? `bytes ${start.join(" ")}...` : "no bytes",
        "a texture is embedded as a PNG file",
      );
    }
    return this.images.push({ bufferView: this.addView(png), mimeType: "image/png" }) - 1;
  }

  /** Add a material. @returns its index (references are checked by {@link GltfWriter.toGlb}) */
  addMaterial(material: GltfMaterial): number {
    return this.materials.push(material) - 1;
  }

  /** Add a mesh. @returns its index (references are checked by {@link GltfWriter.toGlb}) */
  addMesh(mesh: GltfMesh): number {
    return this.meshes.push(mesh) - 1;
  }

  /** Add a node. @returns its index (references are checked by {@link GltfWriter.toGlb}) */
  addNode(node: GltfNode): number {
    return this.nodes.push(node) - 1;
  }

  /** Add a skin. @returns its index (references are checked by {@link GltfWriter.toGlb}) */
  addSkin(skin: GltfSkin): number {
    return this.skins.push(skin) - 1;
  }

  /** Add an animation. @returns its index (references are checked by {@link GltfWriter.toGlb}) */
  addAnimation(animation: GltfAnimation): number {
    return this.animations.push(animation) - 1;
  }

  /**
   * Add a scene; the first one added is the file's default `scene`.
   *
   * @param nodes the scene's root nodes
   * @returns its index
   */
  addScene(nodes: number[]): number {
    return this.scenes.push(nodes) - 1;
  }

  /**
   * Write the file: the 12-byte GLB header, the JSON chunk padded with spaces
   * to 4 bytes, then the binary chunk, left out when no accessor or texture was
   * added.
   *
   * @returns the `.glb` file's bytes
   * @throws {UnsupportedError} when the file would break one of these rules of
   *   the glTF 2.0 spec, naming the material, mesh, node, skin or animation by index:
   *   - every index is one that was added, and no list is empty;
   *   - materials: `metallicFactor` is 0 to 1; a primitive whose material has a
   *     texture has `TEXCOORD_0`;
   *   - meshes: attributes and morph target deltas of a primitive have a
   *     semantic glTF knows or one starting with `_`, the type and component
   *     type glTF gives it (`JOINTS_n`: VEC4 of unsigned bytes or shorts), and
   *     one element per vertex, each a multiple of 4 bytes; `POSITION` is
   *     written with `bounds`; indices are SCALAR unsigned integers, none past
   *     the vertices; neither has the other's `target`; every primitive has as
   *     many morph targets, and the mesh's and its nodes' `weights` one value
   *     for each;
   *   - nodes: at most one parent, none for a scene's root, and no loop; a
   *     skin or `weights` only with a mesh; a skin only with `JOINTS_0` in the
   *     mesh, and no `JOINTS_n` value past its joints; no NaN or infinite TRS
   *     or weight;
   *   - skins: each joint once, and one inverse bind matrix, a MAT4 of FLOAT,
   *     per joint;
   *   - animation samplers: the input is FLOAT SCALAR written with `bounds`,
   *     strictly increasing, with at least 2 keyframes for `CUBICSPLINE`;
   *   - animation channels: each node and path once per animation; the output
   *     fits the path (see {@link GltfAnimationSampler.output}) in type,
   *     component type and values per keyframe (3 times as many for
   *     `CUBICSPLINE`); `weights` only on a node whose mesh has morph targets
   *
   *   The spec's other rules are not checked, so a file this returns can still
   *   be invalid: for example with `TEXCOORD_1` but no `TEXCOORD_0`, with
   *   `JOINTS_0` but no `WEIGHTS_0`, or with a vertex's `WEIGHTS_0` not summing
   *   to 1. Some are left out so that an exporter can write a source file's own
   *   values as they are: a keyframe time is not negative
   *   (`ACCESSOR_ANIMATION_INPUT_NEGATIVE` to the Khronos validator), and a
   *   node's rotation is a unit quaternion (`VALUE_NOT_IN_RANGE`, which
   *   float32 rounding alone sets off, and `ROTATION_NON_UNIT`).
   */
  toGlb(): Uint8Array {
    this.check();
    const list = <T>(items: T[]): T[] | undefined => (items.length > 0 ? items : undefined);
    const json = {
      asset: { version: "2.0", generator: this.generator },
      scene: this.scenes.length > 0 ? 0 : undefined,
      scenes: list(this.scenes.map((nodes) => ({ nodes }))),
      nodes: list(
        this.nodes.map((n) => ({
          name: n.name,
          mesh: n.mesh,
          skin: n.skin,
          children: n.children,
          translation: n.translation,
          rotation: n.rotation,
          scale: n.scale,
          weights: n.weights,
        })),
      ),
      meshes: list(
        this.meshes.map((m) => ({
          name: m.name,
          primitives: m.primitives.map((p) => ({
            attributes: p.attributes,
            indices: p.indices,
            material: p.material,
            targets: p.targets,
          })),
          weights: m.weights,
        })),
      ),
      skins: list(
        this.skins.map((s) => ({
          name: s.name,
          inverseBindMatrices: s.inverseBindMatrices,
          joints: s.joints,
        })),
      ),
      animations: list(
        this.animations.map((a) => ({
          name: a.name,
          channels: a.channels.map((c) => ({
            sampler: c.sampler,
            target: { node: c.target.node, path: c.target.path },
          })),
          samplers: a.samplers.map((s) => ({
            input: s.input,
            interpolation: s.interpolation,
            output: s.output,
          })),
        })),
      ),
      materials: list(
        this.materials.map(({ name, baseColorTexture: index, metallicFactor }) => ({
          name,
          pbrMetallicRoughness: {
            baseColorTexture: index === undefined ? undefined : { index },
            metallicFactor,
          },
        })),
      ),
      textures: list(this.images.map((_, source) => ({ source }))),
      images: list(this.images),
      accessors: list(this.accessors),
      bufferViews: list(this.bufferViews),
      buffers: this.byteLength > 0 ? [{ byteLength: this.byteLength }] : undefined,
    };
    return glb(new TextEncoder().encode(JSON.stringify(json)), this.chunks, this.byteLength);
  }

  /**
   * Append a copy of the components, or of a PNG file, to the buffer, 4-aligned,
   * and return its buffer view.
   */
  private addView(data: GltfComponentArray, target?: number): number {
    const { byteLength, BYTES_PER_ELEMENT: size } = data;
    const bytes = new Uint8Array(byteLength + (-byteLength & 3));
    bytes.set(new Uint8Array(data.buffer, data.byteOffset, byteLength));
    if (!HOST_LITTLE_ENDIAN) {
      for (let at = 0; at < byteLength; at += size) bytes.subarray(at, at + size).reverse();
    }
    this.bufferViews.push({ buffer: 0, byteOffset: this.byteLength, byteLength, target });
    this.chunks.push(bytes);
    this.byteLength += bytes.length;
    return this.bufferViews.length - 1;
  }

  /** The spec rules {@link GltfWriter.toGlb} lists, checked on what was added. */
  private check(): void {
    const fail = (where: string, found: string, rule: string): never => {
      throw new UnsupportedError(`glTF ${where}`, found, rule);
    };
    const ref = (where: string, index: number | undefined, length: number, kind: string): void => {
      if (index !== undefined && !(Number.isInteger(index) && index >= 0 && index < length)) {
        fail(where, String(index), `${length} ${kind} were added`);
      }
    };
    const accessor = (where: string, index: number | undefined): void =>
      ref(where, index, this.accessors.length, "accessors");
    const nonEmpty = (where: string, items: unknown[]): void => {
      if (items.length === 0) fail(where, "empty list", "glTF needs at least one");
    };
    const finite = (where: string, values: number[] | undefined): void => {
      const bad = values?.find((value) => !Number.isFinite(value));
      if (bad !== undefined) fail(where, String(bad), "glTF holds finite numbers only");
    };
    /** The morph target count of a mesh, the same in every primitive. */
    const targetCount = (m: GltfMesh, where: string): number => {
      const counts = new Set(m.primitives.map((p) => p.targets?.length ?? 0));
      if (counts.size > 1) {
        fail(where, [...counts].join(" and "), "every primitive needs as many morph targets");
      }
      return m.primitives[0]?.targets?.length ?? 0;
    };

    /** The checks of a primitive's attributes, or of one morph target's. */
    const vertices = (
      where: string,
      attributes: Record<string, number>,
      formats: Map<string, VertexFormat>,
      count?: number,
    ) => {
      const entries = Object.entries(attributes).filter(([, index]) => index !== undefined);
      nonEmpty(`${where} attributes`, entries);
      for (const [key, index] of entries) {
        const at = `${where} ${key}`;
        const name = key.replace(/_[1-9]\d*$/, "_0");
        const takes = formats.get(name);
        const joints = name === "JOINTS_0" && formats === ATTRIBUTES;
        if (!takes && !joints && !key.startsWith("_")) {
          fail(at, "unknown semantic", "one that glTF does not define starts with _");
        }
        accessor(at, index);
        const a = this.accessors[index]!;
        count ??= a.count;
        if (a.count !== count) {
          fail(at, `${a.count} elements`, `every attribute needs one per vertex, ${count}`);
        }
        if (key === "POSITION" && !a.min) fail(at, `accessor ${index}`, "written without bounds");
        const size = this.bufferViews[a.bufferView]!.byteLength / a.count;
        if (size % 4 !== 0) {
          fail(at, `${size}-byte elements`, "a vertex attribute needs a multiple of 4 bytes");
        }
        const bytesOrShorts = [UNSIGNED_BYTE, UNSIGNED_SHORT].includes(a.componentType);
        if (joints && !(a.type === "VEC4" && bytesOrShorts && !a.normalized)) {
          fail(at, format(a), "joints are VEC4 of unsigned bytes or shorts, not normalized");
        }
        const component =
          a.componentType === FLOAT ||
          (a.normalized && takes?.normalized?.includes(a.componentType));
        if (takes && !(takes.types.includes(a.type) && component)) {
          const or = takes.normalized
            ? ` or normalized integers of component type ${takes.normalized.join(", ")}`
            : "";
          fail(at, format(a), `${key} is ${takes.types.join(" or ")} of FLOAT${or}`);
        }
        if (this.bufferViews[a.bufferView]!.target === TARGETS.ELEMENT_ARRAY_BUFFER) {
          fail(at, `accessor ${index}`, "written with the target of indices, ELEMENT_ARRAY_BUFFER");
        }
      }
      return count;
    };
    const format = (a: AccessorJson): string =>
      `${a.normalized ? "normalized " : ""}${a.type} of component type ${a.componentType}`;

    this.materials.forEach(({ baseColorTexture, metallicFactor = 1 }, i) => {
      const where = `material ${i}`;
      ref(`${where} baseColorTexture`, baseColorTexture, this.images.length, "textures");
      if (!(metallicFactor >= 0 && metallicFactor <= 1)) {
        fail(`${where} metallicFactor`, String(metallicFactor), "0 to 1");
      }
    });
    this.meshes.forEach((m, i) => {
      const where = `mesh ${i}`;
      nonEmpty(`${where} primitives`, m.primitives);
      m.primitives.forEach((p, k) => {
        const at = `${where} primitive ${k}`;
        const count = vertices(at, p.attributes, ATTRIBUTES)!;
        accessor(`${at} indices`, p.indices);
        const indices = p.indices === undefined ? undefined : this.accessors[p.indices]!;
        if (indices) {
          const unsigned = [UNSIGNED_BYTE, UNSIGNED_SHORT, UNSIGNED_INT];
          const integers = unsigned.includes(indices.componentType) && !indices.normalized;
          if (indices.type !== "SCALAR" || !integers) {
            fail(`${at} indices`, format(indices), "indices are SCALAR unsigned integers");
          }
          if (this.bufferViews[indices.bufferView]!.target === TARGETS.ARRAY_BUFFER) {
            fail(
              `${at} indices`,
              `accessor ${p.indices}`,
              "written with the target of vertex attributes, ARRAY_BUFFER",
            );
          }
          const { value, at: element } = this.largest[p.indices!]!;
          if (value >= count) {
            fail(`${at} indices element ${element}`, String(value), `the vertices are ${count}`);
          }
        }
        ref(`${at} material`, p.material, this.materials.length, "materials");
        const textured =
          p.material !== undefined && this.materials[p.material]!.baseColorTexture !== undefined;
        if (textured && p.attributes.TEXCOORD_0 === undefined) {
          fail(`${at} material`, String(p.material), "its texture needs TEXCOORD_0");
        }
        if (p.targets) nonEmpty(`${at} targets`, p.targets);
        p.targets?.forEach((t, j) => vertices(`${at} target ${j}`, t, DELTAS, count));
      });
      const targets = targetCount(m, where);
      if (m.weights) nonEmpty(`${where} weights`, m.weights);
      finite(`${where} weights`, m.weights);
      if (m.weights && m.weights.length !== targets) {
        fail(`${where} weights`, `${m.weights.length}`, `one per morph target, ${targets}`);
      }
    });
    const parents: (number | undefined)[] = [];
    this.nodes.forEach((n, i) => {
      const where = `node ${i}`;
      ref(`${where} mesh`, n.mesh, this.meshes.length, "meshes");
      ref(`${where} skin`, n.skin, this.skins.length, "skins");
      if (n.skin !== undefined && n.mesh === undefined) {
        fail(`${where} skin`, String(n.skin), "a node with a skin needs a mesh");
      }
      if (n.skin !== undefined) {
        const { length } = this.skins[n.skin]!.joints;
        const { primitives } = this.meshes[n.mesh!]!;
        if (primitives.every((p) => p.attributes.JOINTS_0 === undefined)) {
          fail(`${where} skin`, String(n.skin), `mesh ${n.mesh} has no JOINTS_0`);
        }
        primitives.forEach((p, k) => {
          const at = `mesh ${n.mesh} primitive ${k}`;
          for (const [key, index] of Object.entries(p.attributes)) {
            if (!key.startsWith("JOINTS_") || index === undefined) continue;
            const { value, at: component } = this.largest[index]!;
            if (value >= length) {
              fail(
                `${where} skin`,
                `joint ${value} in ${at} ${key}, vertex ${Math.floor(component / 4)}`,
                `skin ${n.skin} has ${length} joints`,
              );
            }
          }
        });
      }
      if (n.children) nonEmpty(`${where} children`, n.children);
      n.children?.forEach((child) => {
        ref(`${where} child`, child, this.nodes.length, "nodes");
        if (parents[child] !== undefined) {
          fail(`${where} child`, String(child), `already a child of node ${parents[child]}`);
        }
        parents[child] = i;
      });
      for (const key of ["translation", "rotation", "scale", "weights"] as const) {
        finite(`${where} ${key}`, n[key]);
      }
      if (n.weights) nonEmpty(`${where} weights`, n.weights);
      if (n.weights && n.mesh === undefined) {
        fail(`${where} weights`, `${n.weights.length}`, "a node with weights needs a mesh");
      }
      const mesh = n.mesh === undefined ? undefined : this.meshes[n.mesh];
      if (n.weights && mesh && n.weights.length !== targetCount(mesh, `mesh ${n.mesh}`)) {
        fail(`${where} weights`, `${n.weights.length}`, `one per morph target of mesh ${n.mesh}`);
      }
    });
    // Up from every node, stopping at a node an earlier walk passed: each is passed once.
    const passed: number[] = [];
    this.nodes.forEach((_, i) => {
      let at: number | undefined = i;
      while (at !== undefined && passed[at] === undefined) {
        passed[at] = i;
        at = parents[at];
      }
      if (at !== undefined && passed[at] === i) {
        fail(`node ${at}`, "below itself", "the nodes' children form a loop");
      }
    });
    this.skins.forEach((s, i) => {
      const where = `skin ${i}`;
      nonEmpty(`${where} joints`, s.joints);
      s.joints.forEach((joint) => ref(`${where} joint`, joint, this.nodes.length, "nodes"));
      accessor(`${where} inverseBindMatrices`, s.inverseBindMatrices);
      const matrices = s.inverseBindMatrices;
      if (matrices !== undefined && this.accessors[matrices]!.count !== s.joints.length) {
        fail(
          `${where} inverseBindMatrices`,
          `${this.accessors[matrices]!.count} matrices`,
          `one per joint, ${s.joints.length}`,
        );
      }
      const ibm = matrices === undefined ? undefined : this.accessors[matrices]!;
      if (ibm && !(ibm.type === "MAT4" && ibm.componentType === FLOAT)) {
        fail(
          `${where} inverseBindMatrices`,
          format(ibm),
          "inverse bind matrices are MAT4 of FLOAT",
        );
      }
      const joints = new Map<number, number>();
      s.joints.forEach((joint, k) => {
        const first = joints.get(joint);
        if (first !== undefined) {
          fail(`${where} joint ${k}`, `node ${joint}`, `already joint ${first}`);
        }
        joints.set(joint, k);
      });
    });
    this.animations.forEach((a, i) => {
      const where = `animation ${i}`;
      nonEmpty(`${where} channels`, a.channels);
      nonEmpty(`${where} samplers`, a.samplers);
      a.samplers.forEach((s, k) => {
        accessor(`${where} sampler ${k} input`, s.input);
        accessor(`${where} sampler ${k} output`, s.output);
        const input = this.accessors[s.input]!;
        if (input.componentType !== FLOAT || input.type !== "SCALAR") {
          fail(
            `${where} sampler ${k} input`,
            `accessor ${s.input}`,
            "keyframe times are FLOAT SCALAR",
          );
        }
        if (!input.min) {
          fail(`${where} sampler ${k} input`, `accessor ${s.input}`, "written without bounds");
        }
        if (s.interpolation === "CUBICSPLINE" && input.count < 2) {
          fail(`${where} sampler ${k} input`, `${input.count} keyframes`, "CUBICSPLINE needs 2");
        }
        const chunk = this.chunks[input.bufferView]!;
        const times = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        for (let t = 1; t < input.count; t++) {
          const [before, time] = [times.getFloat32(t * 4 - 4, true), times.getFloat32(t * 4, true)];
          if (time <= before) {
            fail(
              `${where} sampler ${k} input keyframe ${t}`,
              `${time} after ${before}`,
              "keyframe times strictly increase",
            );
          }
        }
      });
      const targeted = new Map<string, number>();
      a.channels.forEach((c, k) => {
        ref(`${where} channel ${k} sampler`, c.sampler, a.samplers.length, "samplers");
        ref(`${where} channel ${k} node`, c.target.node, this.nodes.length, "nodes");
        const { path } = c.target;
        const target = `node ${c.target.node} ${path}`;
        const first = targeted.get(target);
        if (first !== undefined) {
          fail(`${where} channel ${k} target`, target, `already the target of channel ${first}`);
        }
        targeted.set(target, k);
        const s = a.samplers[c.sampler]!;
        const input = this.accessors[s.input]!;
        const output = this.accessors[s.output]!;
        const at = `${where} channel ${k} ${path} output`;
        let per = 1;
        if (path === "weights") {
          const node = this.nodes[c.target.node]!;
          const mesh = node.mesh === undefined ? undefined : this.meshes[node.mesh];
          per = mesh ? targetCount(mesh, `mesh ${node.mesh}`) : 0;
          if (per === 0) {
            fail(
              `${where} channel ${k} node`,
              String(c.target.node),
              "a weights channel needs a node whose mesh has morph targets",
            );
          }
        }
        const type = PATH_TYPES[path];
        if (output.type !== type) fail(at, output.type, `${path} takes ${type}`);
        const float = output.componentType === FLOAT;
        if (!float && (path === "translation" || path === "scale" || !output.normalized)) {
          fail(
            at,
            `component type ${output.componentType}`,
            path === "translation" || path === "scale"
              ? `${path} takes FLOAT`
              : `${path} takes FLOAT or normalized 8- or 16-bit integers`,
          );
        }
        const cubic = s.interpolation === "CUBICSPLINE";
        const expected = input.count * per * (cubic ? 3 : 1);
        if (output.count !== expected) {
          const each = per > 1 ? `${per} (one per morph target)` : "one";
          fail(
            at,
            `${output.count} values for ${input.count} keyframes`,
            cubic
              ? `3 times ${each} per keyframe (in-tangent, value, out-tangent), ${expected}`
              : `${each} per keyframe, ${expected}`,
          );
        }
      });
    });
    this.scenes.forEach((nodes, i) => {
      nonEmpty(`scene ${i} nodes`, nodes);
      nodes.forEach((node) => {
        ref(`scene ${i} node`, node, this.nodes.length, "nodes");
        if (parents[node] !== undefined) {
          fail(`scene ${i} node`, String(node), `not a root: a child of node ${parents[node]}`);
        }
      });
    });
  }
}

/** The largest component of an accessor's data, and the first place it is at. */
function largest(data: GltfComponentArray): { value: number; at: number } {
  let at = 0;
  let value = data[0]!;
  for (let i = 1; i < data.length; i++) {
    const component = data[i]!;
    if (component > value) {
      value = component;
      at = i;
    }
  }
  return { value, at };
}

/** The per-component bounds of an accessor, as glTF's `min` and `max`. */
function bounds(data: GltfComponentArray, width: number): { min: number[]; max: number[] } {
  const min = new Array<number>(width).fill(Infinity);
  const max = new Array<number>(width).fill(-Infinity);
  for (let i = 0; i < data.length; i++) {
    const [value, d] = [data[i]!, i % width];
    if (value < min[d]!) min[d] = value;
    if (value > max[d]!) max[d] = value;
  }
  return { min, max };
}

/** The GLB container around the JSON and the binary chunks (already 4-aligned). */
function glb(json: Uint8Array, chunks: Uint8Array[], binLength: number): Uint8Array {
  const jsonLength = json.length + (-json.length & 3);
  const total = 12 + 8 + jsonLength + (binLength > 0 ? 8 + binLength : 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, CHUNK_JSON, true);
  out.set(json, 20);
  out.fill(0x20, 20 + json.length, 20 + jsonLength);
  if (binLength === 0) return out;
  let at = 20 + jsonLength;
  view.setUint32(at, binLength, true);
  view.setUint32(at + 4, CHUNK_BIN, true);
  at += 8;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}
