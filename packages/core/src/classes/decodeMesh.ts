import { failureReporter, type OnError } from "../errors.js";
import { resourceReaderOf, type ObjectReader } from "../serialized/ObjectReader.js";
import { readMeshData, type MeshData } from "./Mesh.js";

/** Options of {@link decodeMesh}. */
export interface DecodeMeshOptions {
  /**
   * What to do with a submesh whose triangles cannot be decoded: lines or
   * points (`UnsupportedError`), or indices that run past the index buffer or
   * the vertices (`CorruptError`). `"throw"` by default.
   *
   * A submesh left out keeps its place: its entry of `indices` is empty, so
   * `indices[i]` still belongs to `m_SubMeshes[i]`. It is reported with
   * `where.part` `{ kind: "submesh", index: i }`.
   */
  onError?: OnError;
}

/**
 * Read and decode a Mesh, as `reader.read()` does, with a choice of what
 * happens to a submesh that cannot be decoded. AssetStudio has no such mode:
 * one submesh of lines or points fails its whole mesh.
 *
 * Failures are reported in submesh order, once every submesh was tried.
 *
 * @param reader the Mesh object's reader (`asset.reader`, or one of `env.objects`)
 * @param options `onError`
 * @returns what `reader.read()` returns for a Mesh
 * @throws {TypeError} for an `onError` that is not `"throw"`, `"skip"` or a function
 * @throws what `reader.read()` throws for a Mesh. Under `"skip"` or a function,
 *   only for what is not one submesh's own: the object's fields, its vertex
 *   data, or submeshes that together read far more indices than the mesh holds
 * @example
 * const mesh = decodeMesh(asset.reader, {
 *   onError: ({ where, error }) => console.warn(where.part?.index, error.message),
 * });
 */
export function decodeMesh(reader: ObjectReader, options: DecodeMeshOptions = {}): MeshData {
  const report = failureReporter(options.onError, "decodeMesh");
  return readMeshData(reader, resourceReaderOf(reader), report);
}
