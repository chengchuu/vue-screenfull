function attributes(tag) {
  return Object.fromEntries(
    [
      ...tag.matchAll(
        /([:\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g,
      ),
    ].map((item) => [
      item[1].toLowerCase(),
      item[2] ?? item[3] ?? item[4] ?? "",
    ]),
  );
}

module.exports = { attributes };
