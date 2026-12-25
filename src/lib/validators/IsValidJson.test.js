import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import IsValidJson from './IsValidJson.js';

describe('IsValidJson', () => {
    it('passes for valid JSON objects, arrays, and primitives by default', async () => {
        const validator = new IsValidJson();
        for (const payload of ['{"ok":true}', '[1,2,3]', '"hello"', '42', 'null']) {
            validator.setRequest({ getResponseText$: async () => payload });
            assert.equal(await validator.isValid$(), true);
        }
    });

    it('fails for invalid JSON syntax, HTML bodies, and empty bodies by default', async () => {
        const validator = new IsValidJson();
        for (const payload of ['', '   ', '<html>500</html>', '{bad json}']) {
            validator.setRequest({ getResponseText$: async () => payload });
            assert.equal(await validator.isValid$(), false);
            assert.match(await validator.errorMessage$(), /Invalid JSON response/);
        }
    });

    it('supports allowEmpty and rootType constraints', async () => {
        const allowEmpty = new IsValidJson({ allowEmpty: true });
        allowEmpty.setRequest({ getResponseText$: async () => '   ' });
        assert.equal(await allowEmpty.isValid$(), true);

        const objOnly = new IsValidJson({ rootType: 'object' });
        objOnly.setRequest({ getResponseText$: async () => '{"ok":true}' });
        assert.equal(await objOnly.isValid$(), true);
        for (const bad of ['[]', 'null', '"str"']) {
            objOnly.setRequest({ getResponseText$: async () => bad });
            assert.equal(await objOnly.isValid$(), false);
            assert.match(await objOnly.errorMessage$(), /root value must be an object/);
        }

        const arrOnly = new IsValidJson({ rootType: 'array' });
        arrOnly.setRequest({ getResponseText$: async () => '[1,2]' });
        assert.equal(await arrOnly.isValid$(), true);
        arrOnly.setRequest({ getResponseText$: async () => '{}' });
        assert.equal(await arrOnly.isValid$(), false);
        assert.match(await arrOnly.errorMessage$(), /root value must be an array/);
    });

    it('validates constructor options strictly', () => {
        assert.throws(() => new IsValidJson({ rootType: 'string' }), /rootType/);
        assert.throws(() => IsValidJson.parseJson('{}', { rootType: 'string' }), /rootType/);
    });
});
