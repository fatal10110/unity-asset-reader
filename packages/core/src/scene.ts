// Ported from AssetStudio.Utility/YAML/AnimationClipExtensions.cs (MIT, © Perfare / RazTools / Razviar)

// The child walk is BuildTOS's. sceneRoots, the components and the guards against cycles and depth
// are not upstream's.
import type { GameObject } from "./classes/GameObject.js";
import type { PPtr } from "./classes/PPtr.js";
import type { Transform } from "./classes/Transform.js";
import type { Env } from "./env.js";
import { CorruptError } from "./errors.js";
import { ClassID } from "./serialized/ClassID.js";
import type { ObjectReader } from "./serialized/ObjectReader.js";

/** One GameObject of a hierarchy, as {@link walk} yields it. */
export interface SceneNode {
  /** The `GameObject`. */
  gameObject: ObjectReader;
  /** Its `Transform` or `RectTransform`. */
  transform: ObjectReader;
  /**
   * Its components that are loaded, in `m_Component` order, the Transform
   * included. A component pointer that leads nowhere (see {@link Env.resolve})
   * is left out: compare with the GameObject's `m_Component` to find those.
   */
  components: ObjectReader[];
  /** The node it is a child of; `undefined` for the root of the walk. */
  parent: SceneNode | undefined;
}

/** Options of {@link walk}. */
export interface WalkOptions {
  /**
   * How to read a GameObject or a Transform, `obj.read()` by default. The walk
   * reads each once and keeps nothing, so a caller that reads them too, or
   * walks a hierarchy again, can pass a function that keeps what it read.
   */
  read?: (obj: ObjectReader) => unknown;
}

/**
 * How many levels below its root a hierarchy may go: a damaged file must not
 * send a caller that recurses over the nodes into a stack overflow.
 */
const MAX_HIERARCHY_DEPTH = 1024;

const isTransform = (obj: ObjectReader): boolean =>
  obj.type === ClassID.Transform || obj.type === ClassID.RectTransform;

/** The object `pptr` leads to, when it is loaded. */
function follow(env: Env, pptr: PPtr, from: ObjectReader): ObjectReader | undefined {
  const found = env.resolve(pptr, from);
  return found.status === "found" ? found.object : undefined;
}

/** The Transform `pptr` leads to with its data and its GameObject, when both are loaded. */
function followTransform(
  env: Env,
  pptr: PPtr,
  from: ObjectReader,
  read: (obj: ObjectReader) => unknown,
): { gameObject: ObjectReader; transform: ObjectReader; data: Transform } | undefined {
  const transform = follow(env, pptr, from);
  if (!transform || !isTransform(transform)) return undefined;
  const data = read(transform) as Transform;
  const gameObject = follow(env, data.m_GameObject, transform);
  return gameObject?.type === ClassID.GameObject ? { gameObject, transform, data } : undefined;
}

/**
 * The GameObjects at the top of every loaded hierarchy, scenes and prefabs
 * alike: those whose Transform has no father, or one that is not loaded with
 * its GameObject. {@link walk} goes through the hierarchy below each.
 *
 * ```ts
 * for (const root of sceneRoots(env)) {
 *   for (const { gameObject, components } of walk(env, root)) {
 *     console.log(gameObject.read<GameObject>().m_Name, components.length);
 *   }
 * }
 * ```
 *
 * @param env the loaded files
 * @returns the `GameObject` objects, in the order their Transforms have in
 *   `env.objects`, which need not be the order the editor shows. A Transform
 *   whose own GameObject is not loaded gives none
 * @throws {CorruptError} when the `m_Father`s of some Transforms form a cycle,
 *   which no root leads to
 * @throws {Error} / {UnsupportedError} / {CorruptError} as {@link Env.objects}
 *   and `obj.read()` of a Transform do
 */
export function sceneRoots(env: Env): ObjectReader[] {
  const roots: ObjectReader[] = [];
  const data = new Map<ObjectReader, Transform>();
  for (const { reader } of env.assets("Transform", "RectTransform")) {
    data.set(reader, reader.read<Transform>());
  }
  const read = (obj: ObjectReader) => data.get(obj);
  const fathers = new Map<ObjectReader, ObjectReader>();
  for (const [transform, { m_Father, m_GameObject }] of data) {
    const father = followTransform(env, m_Father, transform, read);
    if (father) {
      fathers.set(transform, father.transform);
      continue;
    }
    const gameObject = follow(env, m_GameObject, transform);
    if (gameObject?.type === ClassID.GameObject) roots.push(gameObject);
  }
  // Each Transform's fathers must end at a root; `rooted` holds those known to.
  const rooted = new Set<ObjectReader>();
  for (const transform of data.keys()) {
    const path = new Set<ObjectReader>();
    let at: ObjectReader | undefined = transform;
    while (at && !rooted.has(at)) {
      path.add(at);
      const father = fathers.get(at);
      if (father && path.has(father)) {
        throw new CorruptError(
          `Transform ${at.pathId} in ${at.fileName}: its m_Father ${father.pathId} is below it ` +
            "already (a cycle)",
        );
      }
      at = father;
    }
    for (const seen of path) rooted.add(seen);
  }
  return roots;
}

/**
 * Go through a GameObject's hierarchy: the GameObject itself, then each child's
 * hierarchy in `m_Children` order (depth first, a parent before its children).
 * A UI hierarchy's `RectTransform`s count as Transforms.
 *
 * A child that is not loaded, or whose GameObject is not, is left out with
 * everything below it, as AssetStudio does. Children sit in their parent's
 * file, so that takes a damaged file.
 *
 * In a Unity hierarchy a Transform has one parent, which lists it once. A walk
 * that reaches one again is in a cycle, or would repeat a whole subtree per
 * listing, so it ends in an error. Errors are thrown while iterating, after the
 * nodes before the damage.
 *
 * @param env the env that loaded `root`
 * @param root the `GameObject` to start at: one of {@link sceneRoots}, or any other
 * @param options see {@link WalkOptions}
 * @throws {TypeError} when `root` is not a `GameObject`
 * @throws {CorruptError} when a child was reached before, or lies more than
 *   1024 levels below the root
 * @throws {Error} when a GameObject has no loaded Transform
 * @throws {Error} / {UnsupportedError} / {CorruptError} as {@link Env.resolve}
 *   and `obj.read()` of a GameObject or a Transform do
 */
export function* walk(
  env: Env,
  root: ObjectReader,
  options: WalkOptions = {},
): Generator<SceneNode, void, undefined> {
  const read = options.read ?? ((obj: ObjectReader) => obj.read());
  if (root.type !== ClassID.GameObject) {
    throw new TypeError(`object ${root.pathId} is of class ${root.type}, not a GameObject (1)`);
  }
  const visited = new Set<ObjectReader>();
  type Pending = Pick<SceneNode, "gameObject" | "parent"> & {
    transform?: ObjectReader;
    data?: Transform;
    depth: number;
  };
  // The nodes still to visit, the next one last.
  const pending: Pending[] = [{ gameObject: root, parent: undefined, depth: 0 }];
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { gameObject, parent, depth } = next;
    const components: ObjectReader[] = [];
    // The last one, as upstream's AssetsManager sets m_Transform going through m_Component.
    let own: ObjectReader | undefined;
    for (const { component } of (read(gameObject) as GameObject).m_Component) {
      const found = follow(env, component, gameObject);
      if (!found) continue;
      components.push(found);
      if (isTransform(found)) own = found;
    }
    if (!own) throw new Error(`GameObject ${gameObject.pathId} has no Transform`);
    visited.add(own);
    const node: SceneNode = { gameObject, transform: next.transform ?? own, components, parent };
    yield node;

    const children: Pending[] = [];
    const data = (own === next.transform && next.data) || (read(own) as Transform);
    for (const childPtr of data.m_Children) {
      const child = followTransform(env, childPtr, own, read);
      if (!child) continue;
      if (visited.has(child.transform)) {
        throw new CorruptError(
          `Transform ${own.pathId} in ${own.fileName}: its child ${child.transform.pathId} is ` +
            "in the hierarchy already (a cycle, or a child listed twice)",
        );
      }
      if (depth >= MAX_HIERARCHY_DEPTH) {
        throw new CorruptError(
          `Transform ${own.pathId} in ${own.fileName}: the hierarchy is over ` +
            `${MAX_HIERARCHY_DEPTH} levels deep`,
        );
      }
      visited.add(child.transform);
      children.push({ ...child, parent: node, depth: depth + 1 });
    }
    for (const child of children.reverse()) pending.push(child);
  }
}
