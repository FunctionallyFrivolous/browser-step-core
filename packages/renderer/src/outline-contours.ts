export interface OutlineSegments {
  positions: number[];
  distances: number[];
}

// Red and green mark boundaries between a pixel and its right and upper neighbor.
export function traceOutlineContours(
  pixels: Uint8Array,
  width: number,
  height: number,
  pixelRatio: number,
  originX = 0,
  originY = 0,
): OutlineSegments {
  const edges: Array<[number, number, number]> = [];
  const adjacency = new Map<number, number[]>();
  const stride = width + 1;
  const packed = pixels.byteOffset % 4 === 0
    ? new Uint32Array(pixels.buffer, pixels.byteOffset, width * height)
    : undefined;
  const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  const boundaryMask = littleEndian ? 0x0000ffff : 0xffff0000;
  const addEdge = (a: number, b: number, direction: number) => {
    const index = edges.length;
    edges.push([a, b, direction]);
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
      addEdge(y * stride + x + 1, (y + 1) * stride + x + 1, pixels[offset + 2]);
    }
    if (y + 1 < height && pixels[offset + 1] > 0) {
      addEdge((y + 1) * stride + x, (y + 1) * stride + x + 1, pixels[offset + 2]);
    }
  }

  const positions: number[] = [];
  const distances: number[] = [];
  const visited = new Uint8Array(edges.length);
  const walk = (start: number, first: number) => {
    let vertex = start;
    let edgeIndex = first;
    const vertices = [start];
    const directions: number[] = [];
    while (!visited[edgeIndex]) {
      visited[edgeIndex] = 1;
      const [a, b, direction] = edges[edgeIndex];
      vertex = a === vertex ? b : a;
      vertices.push(vertex);
      directions.push(direction);
      const incident = adjacency.get(vertex)!;
      if (incident.length !== 2) break;
      const following = incident.find((index) => !visited[index]);
      if (following === undefined) break;
      edgeIndex = following;
    }
    let distance = 0;
    const closed = vertices.length > 2 && vertices[0] === vertices.at(-1);
    const point = (index: number) => {
      const n = vertices.length - 1;
      const v = vertices[closed ? (index % n + n) % n : Math.max(0, Math.min(n, index))];
      return [v % stride, Math.floor(v / stride)];
    };
    for (let i = 0; i < directions.length; i++) {
      const [x0, y0] = point(i - 2);
      const [x1, y1] = point(i + 3);
      const angle = (directions[i] - 1) * Math.PI / 254;
      const dx = x1 - x0, dy = y1 - y0;
      const length = Math.hypot(dx, dy);
      const overlaps = directions[i] > 0 && length > 0 &&
        Math.abs((dx * Math.cos(angle) + dy * Math.sin(angle)) / length) > 0.8;
      if (!overlaps) {
        const [x, y] = point(i);
        const [nextX, nextY] = point(i + 1);
        positions.push(
          (originX + x) / pixelRatio, (originY + y) / pixelRatio, 0,
          (originX + nextX) / pixelRatio, (originY + nextY) / pixelRatio, 0,
        );
        distances.push(distance, distance + 1 / pixelRatio);
      }
      distance += 1 / pixelRatio;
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
