// 本人が指定した表記だけを受け付ける。姓の推測や部分一致はしない。
export function validReporterAliases(value) {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.length <= 5 &&
      value.every(
        (name) =>
          typeof name === "string" &&
          name.trim().length > 0 &&
          name.length <= 40 &&
          !/[\u0000-\u001f\u007f]/.test(name),
      ) &&
      new Set(value.map((name) => name.normalize("NFKC").replace(/\s+/g, "")))
        .size === value.length)
  );
}

export function reporterNames(config) {
  return [config.reporter, ...(config.reporterAliases || [])];
}
