// Bridge to luau-web (a Luau VM compiled to JS). Used to evaluate constant
// expressions / decryptor functions inside a sandbox instead of guessing at
// their semantics.
let _state = null;
let _loading = null;

async function getState() {
    if (_state) return _state;
    if (!_loading) {
        _loading = (async () => {
            const { LuauState } = await import("luau-web");
            _state = await LuauState.createAsync();
            return _state;
        })();
    }
    return _loading;
}

/**
 * Evaluate a chunk of Lua and return the array of returned values.
 * @param {string} code
 */
async function evalLua(code) {
    const state = await getState();
    const fn = state.loadstring(code);
    return await fn();
}

module.exports = { getState, evalLua };
