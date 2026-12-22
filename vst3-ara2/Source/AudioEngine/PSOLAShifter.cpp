#include "PSOLAShifter.h"
#include <algorithm>
#include <cmath>
#include <cstring>

namespace voxera::dsp {

namespace {

float sampleContourMidi(const VocalNoteEvent& n, double tSec) {
    const auto& c = n.contour;
    if (c.empty()) return n.originalMidi;
    if (c.size() == 1) return c.front().voiced ? c.front().midiPitch : n.originalMidi;
    if (tSec <= c.front().timeSec) return c.front().voiced ? c.front().midiPitch : n.originalMidi;
    if (tSec >= c.back().timeSec) return c.back().voiced ? c.back().midiPitch : n.originalMidi;

    // Binary search for bracketing frames
    size_t lo = 0;
    size_t hi = c.size() - 1;
    while (hi - lo > 1) {
        const size_t mid = (lo + hi) / 2;
        if (c[mid].timeSec <= tSec) lo = mid;
        else hi = mid;
    }
    const auto& a = c[lo];
    const auto& b = c[hi];
    if (a.voiced && b.voiced) {
        const double span = std::max(1e-6, b.timeSec - a.timeSec);
        const float frac = static_cast<float>((tSec - a.timeSec) / span);
        return a.midiPitch + (b.midiPitch - a.midiPitch) * frac;
    }
    if (a.voiced) return a.midiPitch;
    if (b.voiced) return b.midiPitch;
    return n.originalMidi;
}

inline float readLinear(const float* data, int len, double pos) {
    if (pos < 0.0 || pos >= static_cast<double>(len - 1)) return 0.0f;
    const int i = static_cast<int>(pos);
    const float frac = static_cast<float>(pos - static_cast<double>(i));
    return data[i] + (data[i + 1] - data[i]) * frac;
}

} // namespace

void PSOLAShifter::prepare(double sampleRate, int /*maxBlockSize*/) {
    sampleRate_ = (sampleRate > 0.0) ? sampleRate : 44100.0;
    grainSamples_ = std::max(512, static_cast<int>(sampleRate_ * 0.044));
}

void PSOLAShifter::reset() {}

void PSOLAShifter::renderRegion(const float* src,
                                float* dst,
                                int numSamples,
                                double regionStartSec,
                                const std::vector<VocalNoteEvent>& notes,
                                bool formantLock,
                                bool bypass,
                                float globalPitchShiftSt,
                                float globalFormantShiftSt,
                                float driftSmooth01,
                                float transitionMs,
                                float vibratoKeep) const {
    if (numSamples <= 0 || src == nullptr || dst == nullptr) return;
    std::memcpy(dst, src, static_cast<size_t>(numSamples) * sizeof(float));
    if (bypass) return;

    constexpr double kTwoPi = 6.28318530717958647692;
    constexpr double kPi = 3.14159265358979323846;

    // Real-time VST3 Insert fallback when no ARA notes are populated yet
    if (notes.empty()) {
        if (std::abs(globalPitchShiftSt) < 0.02f && std::abs(globalFormantShiftSt) < 0.05f) return;
        const double ratio = std::pow(2.0, static_cast<double>(globalPitchShiftSt) / 12.0);
        const double rateDiff = std::abs(ratio - 1.0);
        const float sign = (ratio >= 1.0) ? 1.0f : -1.0f;
        const float tilt = std::clamp(
            (formantLock ? (-globalPitchShiftSt * 0.015f) : 0.0f) + globalFormantShiftSt * 0.032f,
            -0.48f, 0.48f);

        double phase = 0.0;
        float lp = 0.0f;
        for (int i = 0; i < numSamples; ++i) {
            phase = std::fmod(phase + rateDiff, static_cast<double>(grainSamples_));
            const double p1 = phase / static_cast<double>(grainSamples_);
            const double p2 = std::fmod(p1 + 0.5, 1.0);
            const float w1 = 0.5f - 0.5f * static_cast<float>(std::cos(kTwoPi * p1));
            const float w2 = 0.5f - 0.5f * static_cast<float>(std::cos(kTwoPi * p2));
            const float v1 = readLinear(src, numSamples, static_cast<double>(i) + (p1 - 0.5) * static_cast<double>(grainSamples_) * static_cast<double>(sign));
            const float v2 = readLinear(src, numSamples, static_cast<double>(i) + (p2 - 0.5) * static_cast<double>(grainSamples_) * static_cast<double>(sign));
            float shifted = (rateDiff < 0.002) ? src[i] : (v1 * w1 + v2 * w2);
            const float hp = shifted - lp;
            lp = shifted * 0.7f + lp * 0.3f;
            dst[i] = shifted + hp * tilt;
        }
        return;
    }

    const float driftAmt = std::clamp(driftSmooth01, 0.0f, 1.0f);
    const float vibAmt = std::clamp(vibratoKeep, 0.0f, 1.5f);
    const float keepSlow = 1.0f - driftAmt * 0.90f;
    const float transSec = std::clamp(transitionMs, 0.0f, 200.0f) * 0.001f;
    const int transSamples = std::max(0, static_cast<int>(transSec * static_cast<float>(sampleRate_)));

    // ~95ms low-pass splits slow vocal drift from fast vibrato modulation (sample-rate independent)
    const float slowAlpha = 1.0f - std::exp(-1.0f / static_cast<float>(std::max(1.0, sampleRate_ * 0.095)));
    const bool macrosActive = (driftAmt > 0.02f) || (std::abs(vibAmt - 1.0f) > 0.02f);

    double phase = 0.0;
    float lp = 0.0f;
    double prevNoteEndSec = -10.0;
    float prevEndShiftSt = globalPitchShiftSt;

    for (size_t ni = 0; ni < notes.size(); ++ni) {
        const auto& n = notes[ni];
        const int sIdx = std::max(0, static_cast<int>((n.startSec - regionStartSec) * sampleRate_));
        const int eIdx = std::min(numSamples, static_cast<int>((n.endSec - regionStartSec) * sampleRate_));
        if (eIdx <= sIdx + 16) continue;

        if (n.isUnvoiced) {
            const float g = std::pow(10.0f, n.gainDb / 20.0f);
            for (int i = sIdx; i < eIdx; ++i) dst[i] = src[i] * g;
            prevNoteEndSec = -10.0;
            continue;
        }

        const bool touchesPrev = (n.startSec - prevNoteEndSec) < 0.085;
        bool touchesNext = false;
        if (ni + 1 < notes.size() && !notes[ni + 1].isUnvoiced) {
            touchesNext = (notes[ni + 1].startSec - n.endSec) < 0.085;
        }

        const float baseShiftSt = (n.targetMidi - n.originalMidi) + globalPitchShiftSt;
        const float totalFormant = n.formantShiftSt + globalFormantShiftSt;
        const float noteDriftAmt = std::clamp(driftAmt + n.driftFlatten * (1.0f - driftAmt), 0.0f, 1.0f);
        const float noteKeepSlow = 1.0f - noteDriftAmt * 0.90f;
        const float noteVibAmt = std::clamp(vibAmt * n.vibratoScale, 0.0f, 1.5f);
        const bool noteMacrosActive = macrosActive || (noteDriftAmt > 0.02f) || (std::abs(noteVibAmt - 1.0f) > 0.02f);

        const bool noteActive =
            noteMacrosActive ||
            (std::abs(baseShiftSt) >= 0.02f) ||
            (std::abs(totalFormant) >= 0.05f) ||
            (std::abs(n.gainDb) >= 0.1f) ||
            (touchesPrev && transSamples > 8 && std::abs(prevEndShiftSt - baseShiftSt) >= 0.05f);

        if (!noteActive) {
            prevNoteEndSec = n.endSec;
            prevEndShiftSt = baseShiftSt;
            continue;
        }

        if (!touchesPrev) {
            phase = 0.0;
        }

        const float gain = std::pow(10.0f, n.gainDb / 20.0f);
        const int fadeIn = touchesPrev ? std::min((eIdx - sIdx) / 6, static_cast<int>(sampleRate_ * 0.002))
                                       : std::min((eIdx - sIdx) / 4, static_cast<int>(sampleRate_ * 0.010));
        const int fadeOut = touchesNext ? std::min((eIdx - sIdx) / 6, static_cast<int>(sampleRate_ * 0.002))
                                        : std::min((eIdx - sIdx) / 4, static_cast<int>(sampleRate_ * 0.010));
        const int noteLen = eIdx - sIdx;
        const int glideSamples = touchesPrev ? std::min(transSamples, noteLen / 2) : 0;

        float slowDev = 0.0f;
        float lastShiftSt = baseShiftSt;
        const double invSr = 1.0 / sampleRate_;
        const double gLen = static_cast<double>(grainSamples_);

        for (int i = sIdx; i < eIdx; ++i) {
            const int local = i - sIdx;
            float shiftSt = baseShiftSt;

            if (noteMacrosActive && !n.contour.empty()) {
                const double tSec = regionStartSec + static_cast<double>(i) * invSr;
                const float localOrig = sampleContourMidi(n, tSec);
                const float rawDev = std::clamp(localOrig - n.originalMidi, -1.5f, 1.5f);
                slowDev += slowAlpha * (rawDev - slowDev);
                const float vibDev = rawDev - slowDev;
                const float desiredDev = slowDev * noteKeepSlow + vibDev * noteVibAmt;
                shiftSt = (n.targetMidi + desiredDev - localOrig) + globalPitchShiftSt;
            }

            if (glideSamples > 0 && local < glideSamples) {
                const float u = static_cast<float>(local) / static_cast<float>(glideSamples);
                const float w = 0.5f - 0.5f * static_cast<float>(std::cos(kPi * static_cast<double>(u)));
                shiftSt = prevEndShiftSt + (shiftSt - prevEndShiftSt) * w;
            }

            shiftSt = std::clamp(shiftSt, -18.0f, 18.0f);
            lastShiftSt = shiftSt;

            const double ratio = std::pow(2.0, static_cast<double>(shiftSt) / 12.0);
            const double rateDiff = std::abs(ratio - 1.0);
            const float sign = (ratio >= 1.0) ? 1.0f : -1.0f;
            const float tilt = std::clamp(
                (formantLock ? (-shiftSt * 0.015f) : 0.0f) + totalFormant * 0.032f,
                -0.48f, 0.48f);

            phase = std::fmod(phase + rateDiff, gLen);
            const double p1 = phase / gLen;
            const double p2 = std::fmod(p1 + 0.5, 1.0);

            const float w1 = 0.5f - 0.5f * static_cast<float>(std::cos(kTwoPi * p1));
            const float w2 = 0.5f - 0.5f * static_cast<float>(std::cos(kTwoPi * p2));

            const float v1 = readLinear(src, numSamples, static_cast<double>(i) + (p1 - 0.5) * gLen * static_cast<double>(sign));
            const float v2 = readLinear(src, numSamples, static_cast<double>(i) + (p2 - 0.5) * gLen * static_cast<double>(sign));
            float shifted = (rateDiff < 0.0015) ? src[i] : (v1 * w1 + v2 * w2);

            const float hp = shifted - lp;
            lp = shifted * 0.7f + lp * 0.3f;
            shifted = (shifted + hp * tilt) * gain;

            float mix = 1.0f;
            if (local < fadeIn) mix = static_cast<float>(local) / static_cast<float>(std::max(1, fadeIn));
            else if (eIdx - i < fadeOut) mix = static_cast<float>(eIdx - i) / static_cast<float>(std::max(1, fadeOut));
            dst[i] = src[i] * (1.0f - mix) + shifted * mix;
        }

        prevNoteEndSec = n.endSec;
        prevEndShiftSt = lastShiftSt;
    }
}

} // namespace voxera::dsp
