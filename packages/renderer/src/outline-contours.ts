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
  segmentLength?: (startX: number, startY: number, endX: number, endY: number, pixel: number, previousPixel: number) => number,
): OutlineSegments {
  const edges: Array<[number, number, number]> = [];
  const adjacency = new Map<number, number[]>();
  const stride = width + 1;
  const packed = pixels.byteOffset % 4 === 0
    ? new Uint32Array(pixels.buffer, pixels.byteOffset, width * height)
    : undefined;
  const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  const boundaryMask = littleEndian ? 0x0000ffff : 0xffff0000;
  const addEdge = (a: number, b: number, pixel: number) => {
    const index = edges.length;
    edges.push([a, b, pixel]);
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
      addEdge(y * stride + x + 1, (y + 1) * stride + x + 1, i);
    }
    if (y + 1 < height && pixels[offset + 1] > 0) {
      addEdge((y + 1) * stride + x, (y + 1) * stride + x + 1, i);
    }
  }

  const positions: number[] = [];
  const distances: number[] = [];
  const visited = new Uint8Array(edges.length);
  const walk = (start: number, first: number) => {
    let vertex = start;
    let edgeIndex = first;
    const vertices = [start];
    const edgePixels: number[] = [];
    while (!visited[edgeIndex]) {
      visited[edgeIndex] = 1;
      const [a, b, pixel] = edges[edgeIndex];
      const next = a === vertex ? b : a;
      vertices.push(next);
      edgePixels.push(pixel);
      vertex = next;
      const incident = adjacency.get(vertex)!;
      if (incident.length !== 2) break;
      const following = incident.find((index) => !visited[index]);
      if (following === undefined) break;
      edgeIndex = following;
    }
    const coordinates = vertices.map((value) => [originX + value % stride, originY + Math.floor(value / stride)]);
    // Measure a smoothed path so pixel stair-steps do not inflate diagonal dash lengths.
    const smoothed = segmentLength ? coordinates.map((coordinate, index) => {
      if (index === 0 || index === coordinates.length - 1) return coordinate;
      let x = 0, y = 0;
      for (let offset = -2; offset <= 2; offset++) {
        const sample = coordinates[Math.max(0, Math.min(coordinates.length - 1, index + offset))];
        x += sample[0];
        y += sample[1];
      }
      return [x / 5, y / 5];
    }) : coordinates;
    let distance = 0;
    for (let index = 0; index < edgePixels.length; index++) {
      const [startX, startY] = coordinates[index];
      const [endX, endY] = coordinates[index + 1];
      positions.push(startX / pixelRatio, startY / pixelRatio, 0, endX / pixelRatio, endY / pixelRatio, 0);
      const length = segmentLength?.(
        ...smoothed[index] as [number, number], ...smoothed[index + 1] as [number, number],
        edgePixels[index], index === 0 ? -1 : edgePixels[index - 1],
      ) ?? 1 / pixelRatio;
      distances.push(distance, distance + length);
      distance += length;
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
