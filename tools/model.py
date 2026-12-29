"""Fully convolutional character detector over the normalised diagram."""

import torch
from torch import nn

from synth import CLASSES

STRIDE = 4


def conv(a, b, stride=1, k=3):
    return nn.Sequential(
        nn.Conv2d(a, b, k, stride, k // 2, bias=False), nn.BatchNorm2d(b), nn.ReLU(True)
    )


class Block(nn.Module):
    def __init__(self, n):
        super().__init__()
        self.body = nn.Sequential(conv(n, n), conv(n, n))

    def forward(self, x):
        return x + self.body(x)


class Detector(nn.Module):
    def __init__(self, a=24, b=48, c=112, d=192):
        super().__init__()
        self.s4 = nn.Sequential(conv(1, a, 2, 5), conv(a, b, 2), Block(b))
        self.s8 = nn.Sequential(conv(b, c, 2), Block(c), Block(c))
        self.s16 = nn.Sequential(conv(c, d, 2), Block(d), Block(d))
        self.up8 = nn.Sequential(conv(d + c, c, k=1), Block(c))
        self.up4 = nn.Sequential(conv(c + b, 64, k=1), conv(64, 64), conv(64, 112, k=1))
        # Class logits, then one orientation logit and one log-size value.
        self.head = nn.Conv2d(112, len(CLASSES) + 2, 1)

    def forward(self, x):
        x = x / 127.5 - 1
        p4 = self.s4(x)
        p8 = self.s8(p4)
        up = lambda t: nn.functional.interpolate(t, scale_factor=2.0, mode="nearest")
        p8 = self.up8(torch.cat([up(self.s16(p8)), p8], 1))
        return self.head(self.up4(torch.cat([up(p8), p4], 1)))
