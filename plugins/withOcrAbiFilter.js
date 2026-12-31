const { withAppBuildGradle, withGradleProperties } = require('@expo/config-plugins');

const MARKER = '// course-table-app: filter Android ABIs for offline OCR size control';

/**
 * Restrict native ABI compilation & packaging to `arm64-v8a` by default
 * (override via `OCR_ANDROID_ABIS=arm64-v8a,armeabi-v7a` if 32-bit device
 * support is needed). Offsets the ~15-20 MB ONNX Runtime + PP-OCRv4 payload
 * and speeds up native C++ builds by skipping unused ABIs.
 */
module.exports = function withOcrAbiFilter(config) {
  const abis = (process.env.OCR_ANDROID_ABIS || 'arm64-v8a')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const abiCsv = abis.join(',');
  const abiList = abis.map((abi) => `"${abi}"`).join(', ');

  config = withGradleProperties(config, (cfg) => {
    const existing = cfg.modResults.find(
      (item) => item.type === 'property' && item.key === 'reactNativeArchitectures',
    );
    if (existing) {
      existing.value = abiCsv;
    } else {
      cfg.modResults.push({
        type: 'property',
        key: 'reactNativeArchitectures',
        value: abiCsv,
      });
    }
    return cfg;
  });

  return withAppBuildGradle(config, (cfg) => {
    if (cfg.modResults.language !== 'groovy') {
      throw new Error('withOcrAbiFilter requires Android Groovy build.gradle');
    }

    const contents = cfg.modResults.contents;
    if (contents.includes(MARKER)) return cfg;

    const snippet = [
      `        ${MARKER}`,
      '        ndk {',
      `            abiFilters ${abiList}`,
      '        }',
    ].join('\n');

    const defaultConfigMatch = /defaultConfig\s*\{/.exec(contents);
    if (!defaultConfigMatch) {
      throw new Error('withOcrAbiFilter: could not locate defaultConfig block in android/app/build.gradle');
    }

    const insertAt = defaultConfigMatch.index + defaultConfigMatch[0].length;
    cfg.modResults.contents =
      contents.slice(0, insertAt) + '\n' + snippet + contents.slice(insertAt);
    return cfg;
  });
};
