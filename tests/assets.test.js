const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const exists = file => fs.existsSync(path.join(root, file));
const pngSize = file => {
  const data = fs.readFileSync(path.join(root, file));
  return `${data.readUInt32BE(16)}x${data.readUInt32BE(20)}`;
};

const manifest = JSON.parse(read('manifest.json'));
const cached = [...read('sw.js').matchAll(/'\.\/([^']+)'/g)].map(match => match[1]);
const linked = [...read('index.html').matchAll(/(?:href|src)="(assets\/[^"]+)"/g)].map(match => match[1]);

describe('icons and offline files', () => {
  test('every cached file exists', () => {
    cached.forEach(file => expect([file, exists(file)]).toEqual([file, true]));
  });

  test('every icon the page or manifest uses exists and is cached', () => {
    const used = [...linked, ...manifest.icons.map(icon => icon.src)];
    expect(used.length).toBeGreaterThan(0);
    used.forEach(file => {
      expect([file, exists(file)]).toEqual([file, true]);
      expect(cached).toContain(file);
    });
  });

  test('manifest icons have the size they claim', () => {
    manifest.icons.forEach(icon => expect(pngSize(icon.src)).toBe(icon.sizes));
  });

  test('the maskable icon is a separate file from the ordinary one', () => {
    const src = purpose => manifest.icons.filter(icon => icon.purpose === purpose).map(icon => icon.src);
    expect(src('maskable')).toHaveLength(1);
    expect(src('any')).not.toContain(src('maskable')[0]);
  });

  test('the cache name follows the package version', () => {
    const { version } = JSON.parse(read('package.json'));
    expect(read('sw.js')).toContain(`'prompt-forge-v${version}'`);
  });
});
