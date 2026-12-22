#pragma once
#include "PitchDetector.h"
#include <vector>

namespace voxera::dsp {

class PSOLAShifter {
public:
    void prepare(double sampleRate, int maxBlockSize);
    void reset();

    void renderRegion(const float* src,
                      float* dst,
                      int numSamples,
                      double regionStartSec,
                      const std::vector<VocalNoteEvent>& notes,
                      bool formantLock,
                      bool bypass,
                      float globalPitchShiftSt = 0.0f,
                      float globalFormantShiftSt = 0.0f,
                      float driftSmooth01 = 0.0f,
                      float transitionMs = 65.0f,
                      float vibratoKeep = 1.0f) const;

private:
    double sampleRate_ = 44100.0;
    int grainSamples_ = 1920;
};

} // namespace voxera::dsp
