export interface OutlineSegments {
  positions: number[];
  distances: number[];
}

// Red and green mark boundaries; blue bits distinguish self-occlusion from outer boundaries.
export function traceOutlineContours(
  pixels: Uint8Array,
  width: number,
  height: number,
  pixelRatio: number,
  originX = 0,
  originY = 0,
  minSelfOcclusionLength = 0,
): OutlineSegments {
  const edges: Array<[number, number]> = [];
  const selfOcclusion: boolean[] = [];
  const adjacency = new Map<number, number[]>();
  const stride = width + 1;
  const packed = pixels.byteOffset % 4 === 0
    ? new Uint32Array(pixels.buffer, pixels.byteOffset, width * height)
    : undefined;
  const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  const boundaryMask = littleEndian ? 0x0000ffff : 0xffff0000;
  const addEdge = (a: number, b: number, isSelfOcclusion: boolean) => {
    const index = edges.length;
    edges.push([a, b]);
    selfOcclusion.push(isSelfOcclusion);
    for (const vertex of [a, b]) {
      const incident = adjacency.get(vertex) ?? [];
      incident.push(index);
      adjacency.set(vertex, incident);
    }
  };
  const count = width * height;
  for (let i = 0; i < count; i++) {
    if (packed && i + 7 < count &&
        ((packed[i] | packed[i + 1] | packed[i + 2] | packed[i + 3] |
          packed[i + 4] | packed[i + 5] | packed[i + 6] | packed[i + 7]) & boundaryMask) === 0) {
      i += 7;
      continue;
    }
    const offset = i * 4;
    if (pixels[offset] === 0 && pixels[offset + 1] === 0) continue;
    const x = i % width;
    const y = Math.floor(i / width);
    if (x + 1 < width && pixels[offset] > 0) {
      addEdge(y * stride + x + 1, (y + 1) * stride + x + 1, (pixels[offset + 2] & 64) !== 0);
    }
    if (y + 1 < height && pixels[offset + 1] > 0) {
      addEdge((y + 1) * stride + x, (y + 1) * stride + x + 1, (pixels[offset + 2] & 128) !== 0);
    }
  }

  const positions: number[] = [];
  const distances: number[] = [];
  const visited = new Uint8Array(edges.length);
  if (minSelfOcclusionLength > 0) {
    const examined = new Uint8Array(edges.length);
    for (let i = 0; i < edges.length; i++) {
      if (examined[i]) continue;
      const component = [i];
      examined[i] = 1;
      let hasOuterBoundary = false;
      for (let j = 0; j < component.length; j++) {
        const index = component[j];
        if (!selfOcclusion[index]) hasOuterBoundary = true;
        for (const vertex of edges[index]) {
          for (const neighbor of adjacency.get(vertex)!) {
            if (!examined[neighbor]) {
              examined[neighbor] = 1;
              component.push(neighbor);
            }
          }
        }
      }
      if (!hasOuterBoundary && component.length / pixelRatio < minSelfOcclusionLength) {
        for (const index of component) visited[index] = 1;
      }
    }
  }
  const walk = (start: number, first: number) => {
    let vertex = start;
    let edgeIndex = first;
    let distance = 0;
    while (!visited[edgeIndex]) {
      visited[edgeIndex] = 1;
      const [a, b] = edges[edgeIndex];
      const next = a === vertex ? b : a;
      positions.push(
        (originX + vertex % stride) / pixelRatio, (originY + Math.floor(vertex / stride)) / pixelRatio, 0,
        (originX + next % stride) / pixelRatio, (originY + Math.floor(next / stride)) / pixelRatio, 0,
      );
      distances.push(distance, distance + 1 / pixelRatio);
      distance += 1 / pixelRatio;
      vertex = next;
      const incident = adjacency.get(vertex)!;
      if (incident.length !== 2) break;
      const following = incident.find((index) => !visited[index]);
      if (following === undefined) break;
      edgeIndex = following;
    }
  };
  for (const [vertex, incident] of adjacency) {
    if (incident.length === 2) continue;
    for (const index of incident) if (!visited[index]) walk(vertex, index);
  }
  for (let i = 0; i < edges.length; i++) {
    if (!visited[i]) walk(edges[i][0], i);
  }
  return { positions, distances };
}
