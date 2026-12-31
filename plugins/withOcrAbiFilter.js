const { withAppBuildGradle } = require('@expo/config-plugins');

const MARKER = '// course-table-app: filter Android ABIs for offline OCR size control';

/**
 * Restrict native ABI packaging to `arm64-v8a` by default (override via
 * `OCR_ANDROID_ABIS=arm64-v8a,armeabi-v7a` if 32-bit device support is needed).
 * Offsets the ~15-20 MB ONNX Runtime + PP-OCRv4 payload by dropping unused
 * x86 / x86_64 / armeabi-v7a libraries.
 */
module.exports = function withOcrAbiFilter(config) {
  return withAppBuildGradle(config, (config) => {
    if (config.modResults.language !== 'groovy') {
      throw new Error('withOcrAbiFilter requires Android Groovy build.gradle');
    }

    const contents = config.modResults.contents;
    if (contents.includes(MARKER)) return config;

    const abis = (process.env.OCR_ANDROID_ABIS || 'arm64-v8a')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const abiList = abis.map((abi) => `"${abi}"`).join(', ');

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
    config.modResults.contents =
      contents.slice(0, insertAt) + '\n' + snippet + contents.slice(insertAt);
    return config;
  });
};
