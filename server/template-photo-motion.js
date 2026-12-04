// Input is one photo already cropped and scaled to the output dimensions.
function photoMotionFilter(motion, frames, fps = 30) {
  if (!Number.isSafeInteger(frames) || frames < 1 || !Number.isSafeInteger(fps) || fps < 1 ||
      !['hold', 'push-in', 'pull-out'].includes(motion)) throw new Error('固定模板照片镜头配置无效。');
  const still = `format=yuv420p,fps=${fps},trim=end_frame=1,loop=loop=${frames - 1}:size=1:start=0`;
  if (motion === 'hold' || frames === 1) return still;

  // perspective numbers input frames from 1. Expand the four corners symmetrically
  // by up to 4% per side, retaining the same center at subpixel precision.
  const progress = motion === 'push-in' ? `(in-1)/${frames - 1}` : `(${frames}-in)/${frames - 1}`;
  const dx = `W*0.04*${progress}`, dy = `H*0.04*${progress}`;
  const left = `-${dx}`, right = `W+${dx}`, top = `-${dy}`, bottom = `H+${dy}`;
  return `${still},perspective=sense=destination:eval=frame:interpolation=cubic:` +
    `x0=${left}:y0=${top}:x1=${right}:y1=${top}:x2=${left}:y2=${bottom}:x3=${right}:y3=${bottom}`;
}

module.exports = { photoMotionFilter };
