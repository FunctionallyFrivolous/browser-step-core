/// <reference types="vite/client" />

const modelUrls = import.meta.glob<string>(
  ["./models/*.[sS][tT][eE][pP]", "./models/*.[sS][tT][pP]"],
  { eager: true, query: "?url", import: "default" },
);

export const sampleModels = Object.entries(modelUrls)
  .map(([path, url]) => ({ name: path.slice("./models/".length), url }))
  .sort((a, b) => a.name.localeCompare(b.name));

export const defaultSample = sampleModels.find(
  ({ name }) => name === "multibodyTest.step",
);
