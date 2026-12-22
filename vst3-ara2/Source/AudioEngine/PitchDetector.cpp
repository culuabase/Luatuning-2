#include "PitchDetector.h"
#include <algorithm>
#include <cmath>

namespace voxera::dsp {

namespace {

float computeMedian(std::vector<float>& vals) {
    if (vals.empty()) return 0.0f;
    const size_t mid = vals.size() / 2;
    std::nth_element(vals.begin(), vals.begin() + static_cast<std::ptrdiff_t>(mid), vals.end());
    float m = vals[mid];
    if ((vals.size() % 2) == 0 && mid > 0) {
        const auto prevMax = *std::max_element(vals.begin(), vals.begin() + static_cast<std::ptrdiff_t>(mid));
        m = 0.5f * (prevMax + m);
    }
    return m;
}

PitchFrame detectFrameYinEnhanced(std::span<const float> centeredFrame,
                                  double sampleRate,
                                  int frameSize,
                                  float minFreqHz,
                                  float maxFreqHz,
                                  float yinThreshold,
                                  bool hasPrevMidi,
                                  float prevMidi,
                                  double timeSec,
                                  float rms) {
    PitchFrame out;
    out.timeSec = timeSec;
    out.rms = rms;

    const int half = frameSize / 2;
    const int minTau = std::max(2, static_cast<int>(sampleRate / maxFreqHz));
    const int maxTau = std::min(half - 2, static_cast<int>(sampleRate / minFreqHz));
    if (maxTau <= minTau + 2) return out;

    std::vector<float> cmnd(static_cast<size_t>(maxTau + 1), 1.0f);
    float runningSum = 0.0f;
    for (int tau = 1; tau <= maxTau; ++tau) {
        float diff = 0.0f;
        for (int i = 0; i < half; ++i) {
            const float d = centeredFrame[static_cast<size_t>(i)] - centeredFrame[static_cast<size_t>(i + tau)];
            diff += d * d;
        }
        runningSum += diff;
        cmnd[static_cast<size_t>(tau)] = (runningSum > 1e-9f)
                                             ? (diff * static_cast<float>(tau) / runningSum)
                                             : 1.0f;
    }

    // Collect local minima candidates and penalize octave flips against previous voiced pitch
    float bestScore = 1e9f;
    float bestCmnd = 1.0f;
    float bestMidi = 0.0f;
    bool found = false;

    for (int tau = minTau + 1; tau < maxTau - 1; ++tau) {
        const float val = cmnd[static_cast<size_t>(tau)];
        if (val < 0.36f && val <= cmnd[static_cast<size_t>(tau - 1)] && val <= cmnd[static_cast<size_t>(tau + 1)]) {
            float betterTau = static_cast<float>(tau);
            const float s0 = cmnd[static_cast<size_t>(tau - 1)];
            const float s1 = val;
            const float s2 = cmnd[static_cast<size_t>(tau + 1)];
            const float denom = 2.0f * (s0 - 2.0f * s1 + s2);
            if (std::abs(denom) > 1e-6f) {
                betterTau += (s0 - s2) / denom;
            }
            if (betterTau <= 1.0f) continue;

            const float freq = static_cast<float>(sampleRate) / betterTau;
            const float midi = 69.0f + 12.0f * std::log2(freq / 440.0f);

            float penalty = val;
            if (val >= yinThreshold) penalty += 0.08f;
            if (hasPrevMidi) {
                const float dist = std::abs(midi - prevMidi);
                if (dist > 9.0f && dist < 15.0f) {
                    penalty += 0.14f; // strong penalty against spurious octave jumps
                } else if (dist < 4.0f) {
                    penalty -= 0.04f; // reward melodic continuity
                }
            }

            if (penalty < bestScore) {
                bestScore = penalty;
                bestCmnd = val;
                bestMidi = midi;
                found = true;
            }
        }
    }

    if (!found) return out;
    const float confidence = std::clamp(1.0f - bestCmnd, 0.0f, 1.0f);
    if (confidence < 0.54f || bestMidi < 36.0f || bestMidi > 88.0f) return out;

    out.midiPitch = bestMidi;
    out.confidence = confidence;
    out.voiced = true;
    return out;
}

} // namespace

PitchDetector::PitchDetector(double sampleRate, int frameSize, int hopSize)
    : sampleRate_(sampleRate), frameSize_(frameSize), hopSize_(hopSize) {}

void PitchDetector::prepare(double newSampleRate) {
    sampleRate_ = newSampleRate;
}

PitchFrame PitchDetector::analyzeFrame(std::span<const float> monoFrame, double timeSec) const {
    PitchFrame out;
    out.timeSec = timeSec;
    if (monoFrame.size() < static_cast<size_t>(frameSize_)) return out;

    double energy = 0.0;
    double mean = 0.0;
    int zeroCrossings = 0;
    for (int i = 0; i < frameSize_; ++i) {
        const float s = monoFrame[static_cast<size_t>(i)];
        energy += static_cast<double>(s) * s;
        mean += static_cast<double>(s);
        if (i > 0 && ((s >= 0.0f) != (monoFrame[static_cast<size_t>(i - 1)] >= 0.0f)))
            ++zeroCrossings;
    }

    out.rms = std::sqrt(static_cast<float>(energy / frameSize_));
    const float zcr = static_cast<float>(zeroCrossings) / static_cast<float>(frameSize_);
    if (out.rms < 0.012f || zcr > 0.21f) {
        return out;
    }

    const float dc = static_cast<float>(mean / frameSize_);
    std::vector<float> centered(static_cast<size_t>(frameSize_));
    for (int i = 0; i < frameSize_; ++i) {
        centered[static_cast<size_t>(i)] = monoFrame[static_cast<size_t>(i)] - dc;
    }

    return detectFrameYinEnhanced(centered, sampleRate_, frameSize_, 72.0f, 1020.0f, 0.14f,
                                  false, 0.0f, timeSec, out.rms);
}

std::vector<VocalNoteEvent> PitchDetector::segmentBuffer(std::span<const float> monoSamples) const {
    std::vector<VocalNoteEvent> notes;
    if (monoSamples.size() < static_cast<size_t>(frameSize_)) return notes;

    const int numFrames = static_cast<int>((monoSamples.size() - static_cast<size_t>(frameSize_)) / static_cast<size_t>(hopSize_));
    if (numFrames <= 4) return notes;

    // Pass 1: RMS, ZCR, and dynamic silence threshold matching Web Studio pitchDetector.ts
    std::vector<float> rmsList(static_cast<size_t>(numFrames), 0.0f);
    std::vector<float> zcrList(static_cast<size_t>(numFrames), 0.0f);
    float maxRms = 1e-6f;

    for (int f = 0; f < numFrames; ++f) {
        const size_t start = static_cast<size_t>(f * hopSize_);
        double sumSq = 0.0;
        int zc = 0;
        float prev = monoSamples[start];
        for (int i = 0; i < frameSize_; ++i) {
            const float s = monoSamples[start + static_cast<size_t>(i)];
            sumSq += static_cast<double>(s) * s;
            if (i > 0 && ((s >= 0.0f) != (prev >= 0.0f))) ++zc;
            prev = s;
        }
        const float rms = std::sqrt(static_cast<float>(sumSq / frameSize_));
        rmsList[static_cast<size_t>(f)] = rms;
        if (rms > maxRms) maxRms = rms;
        zcrList[static_cast<size_t>(f)] = static_cast<float>(zc) / static_cast<float>(frameSize_);
    }

    const float silenceThreshold = std::max(0.012f, maxRms * 0.075f);

    // Pass 2: Continuity-biased YIN with DC offset removal
    std::vector<PitchFrame> frames(static_cast<size_t>(numFrames));
    std::vector<float> centered(static_cast<size_t>(frameSize_));
    bool hasPrev = false;
    float prevMidi = 0.0f;
    int unvoicedGap = 0;

    for (int f = 0; f < numFrames; ++f) {
        const size_t start = static_cast<size_t>(f * hopSize_);
        const double timeSec = static_cast<double>(start + static_cast<size_t>(frameSize_ / 2)) / sampleRate_;
        const float rms = rmsList[static_cast<size_t>(f)];
        const float normAmp = std::min(1.0f, rms / maxRms);
        const float zcr = zcrList[static_cast<size_t>(f)];

        if (rms < silenceThreshold || zcr > 0.21f) {
            frames[static_cast<size_t>(f)] = { timeSec, 0.0f, normAmp, 0.0f, false };
            if (++unvoicedGap > 18) hasPrev = false;
            continue;
        }

        double mean = 0.0;
        for (int i = 0; i < frameSize_; ++i) {
            mean += static_cast<double>(monoSamples[start + static_cast<size_t>(i)]);
        }
        const float dc = static_cast<float>(mean / frameSize_);
        for (int i = 0; i < frameSize_; ++i) {
            centered[static_cast<size_t>(i)] = monoSamples[start + static_cast<size_t>(i)] - dc;
        }

        PitchFrame pf = detectFrameYinEnhanced(centered, sampleRate_, frameSize_, 72.0f, 1020.0f, 0.14f,
                                               hasPrev, prevMidi, timeSec, normAmp);
        frames[static_cast<size_t>(f)] = pf;
        if (pf.voiced) {
            hasPrev = true;
            prevMidi = pf.midiPitch;
            unvoicedGap = 0;
        } else if (++unvoicedGap > 18) {
            hasPrev = false;
        }
    }

    // Pass 3: 3-point median despike + gentle Gaussian smoothing (kills 1-2 frame octave spikes!)
    std::vector<float> origMidis(static_cast<size_t>(numFrames), 0.0f);
    for (int i = 0; i < numFrames; ++i) origMidis[static_cast<size_t>(i)] = frames[static_cast<size_t>(i)].midiPitch;
    for (int i = 1; i < numFrames - 1; ++i) {
        const auto& a = frames[static_cast<size_t>(i - 1)];
        auto& b = frames[static_cast<size_t>(i)];
        const auto& c = frames[static_cast<size_t>(i + 1)];
        if (a.voiced && b.voiced && c.voiced) {
            std::vector<float> tri = { origMidis[static_cast<size_t>(i - 1)],
                                       origMidis[static_cast<size_t>(i)],
                                       origMidis[static_cast<size_t>(i + 1)] };
            const float m = computeMedian(tri);
            if (std::abs(origMidis[static_cast<size_t>(i)] - m) > 0.65f) {
                b.midiPitch = m;
            } else {
                b.midiPitch = origMidis[static_cast<size_t>(i - 1)] * 0.16f +
                              origMidis[static_cast<size_t>(i)] * 0.68f +
                              origMidis[static_cast<size_t>(i + 1)] * 0.16f;
            }
        } else if (b.voiced && !a.voiced && !c.voiced) {
            // Isolated single-frame spike -> unvoiced
            b.voiced = false;
            b.midiPitch = 0.0f;
        }
    }

    // Pass 4: Running-median note segmentation matching Web Studio pitchDetector.ts
    const double hopSec = static_cast<double>(hopSize_) / sampleRate_;
    int nextId = 1;
    int i = 0;

    while (i < numFrames) {
        if (!frames[static_cast<size_t>(i)].voiced) {
            ++i;
            continue;
        }

        const int segStart = i;
        std::vector<float> seedPitches;
        seedPitches.push_back(frames[static_cast<size_t>(i)].midiPitch);
        float runningMedian = frames[static_cast<size_t>(i)].midiPitch;
        ++i;

        while (i < numFrames) {
            const auto& curr = frames[static_cast<size_t>(i)];
            if (!curr.voiced) {
                if (i + 4 < numFrames &&
                    frames[static_cast<size_t>(i + 2)].voiced &&
                    std::abs(frames[static_cast<size_t>(i + 2)].midiPitch - runningMedian) < 0.85f) {
                    ++i;
                    continue;
                }
                break;
            }

            const int segLen = i - segStart;
            if (segLen > 8 && std::abs(curr.midiPitch - runningMedian) > 0.82f) {
                const bool nextSustained =
                    i + 2 < numFrames &&
                    frames[static_cast<size_t>(i + 1)].voiced &&
                    frames[static_cast<size_t>(i + 2)].voiced &&
                    std::abs(frames[static_cast<size_t>(i + 1)].midiPitch - runningMedian) > 0.72f;
                if (nextSustained) break;
            }

            seedPitches.push_back(curr.midiPitch);
            if (segLen >= 4 && segLen <= 28) {
                const size_t skip = std::min(static_cast<size_t>(4), seedPitches.size() - 1);
                std::vector<float> tail(seedPitches.begin() + static_cast<std::ptrdiff_t>(skip), seedPitches.end());
                runningMedian = computeMedian(tail);
            }
            ++i;
        }

        const int segEnd = i;
        const double dur = static_cast<double>(segEnd - segStart) * hopSec;
        std::vector<PitchFrame> slice;
        std::vector<float> voicedPitches;
        slice.reserve(static_cast<size_t>(segEnd - segStart));

        float sumRms = 0.0f;
        for (int k = segStart; k < segEnd; ++k) {
            const auto& f = frames[static_cast<size_t>(k)];
            slice.push_back(f);
            if (f.voiced) {
                voicedPitches.push_back(f.midiPitch);
                sumRms += f.rms;
            }
        }
        const float meanRms = voicedPitches.empty() ? 0.0f : (sumRms / static_cast<float>(voicedPitches.size()));

        if (dur >= 0.072 && voicedPitches.size() >= 7 && meanRms >= 0.085f) {
            std::sort(voicedPitches.begin(), voicedPitches.end());
            const size_t trim = static_cast<size_t>(static_cast<float>(voicedPitches.size()) * 0.16f);
            const size_t endIdx = std::max(trim + 1, voicedPitches.size() - trim);
            std::vector<float> core(voicedPitches.begin() + static_cast<std::ptrdiff_t>(trim),
                                    voicedPitches.begin() + static_cast<std::ptrdiff_t>(std::min(voicedPitches.size(), endIdx)));
            const float origMidi = computeMedian(core);

            VocalNoteEvent ev;
            ev.id = nextId++;
            ev.startSec = std::max(0.0, slice.front().timeSec - hopSec * 0.4);
            ev.endSec = slice.back().timeSec + hopSec * 0.6;
            ev.originalMidi = origMidi;
            ev.targetMidi = origMidi;
            ev.contour = std::move(slice);
            notes.push_back(std::move(ev));
        }
    }

    return notes;
}

} // namespace voxera::dsp
