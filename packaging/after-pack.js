// electron-builder takes one afterPack hook; each step skips the platforms it is not for.
const vcRuntime = require('./after-pack-vc-runtime');
const macUuid = require('./after-pack-mac-uuid');

exports.default = async function afterPack(context) {
  await vcRuntime.default(context);
  await macUuid.default(context);
};
