/*
 * Copyright (c) 2026 CTO's Club LLC. All rights reserved.
 * Author: Alex Baretta (alex@baretta.com).
 *
 * This file is proprietary and confidential. It is the property of CTO's Club LLC.
 * No part of this file may be used, copied, modified, distributed, reverse
 * engineered, disassembled, publicly displayed, or made available to third
 * parties without a separate written license from CTO's Club LLC.
 *
 * No rights are granted by this notice beyond the permissions explicitly
 * granted in the governing license.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
    parseJsonLosslessly,
    stringifyJsonLosslessly,
} from '../src/lossless-json.js';

describe('TSTS lossless JSON codec', () => {
    it('round-trips exact numbers', () => {
        const jsonText =
            '{"unsafe":9007199254740993,'
            + '"decimal":1.0000000000000000000001}';

        assert.equal(
            stringifyJsonLosslessly(parseJsonLosslessly(jsonText)),
            jsonText
        );
    });

    it('rejects malformed and unsupported values', () => {
        assert.throws(() => parseJsonLosslessly('{'));
        assert.throws(() => stringifyJsonLosslessly(1n));
    });
});
