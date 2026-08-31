// Prometheus (vmify) devirtualizer.
// Clean port of reference/promdeobf/main.js into a library function:
//   devirtualize(src, opts) -> { code, report }
// Each stage is individually guarded: a failing stage degrades the output
// instead of killing the whole run.

const beautify = require("./mods/beautifier");
const { parse, defaultOptions } = require("./mods/luaparse");
const simpleAst = require("./mods/simple-ast");
const { inline, setInlineOptions } = require("./mods/inlinev4");
const localify = require("./mods/localify");
const { is, search, searchIs, print } = require("./mods/helper");
const indexCleaner = require("./mods/indexCleaner");
const indexFixer = require("./mods/indexFixer");
const query = require("./mods/query");

const runStep = (step, ...args) => require("./reversing/" + step)(...args);

defaultOptions.comments = false;

class NotVmStyle extends Error {
    constructor(msg) {
        super(msg);
        this.name = "NotVmStyle";
    }
}

/**
 * @param {string} src raw lua source
 * @param {any} opts { state: LuauState, log?: (...a)=>void }
 * @returns {Promise<{ code: string, report: any }>}
 */
async function devirtualize(src, opts) {
    const { state, log = () => {} } = opts;
    const warnings = [];
    const report = {
        obfuscator: "prometheus",
        mode: "vm",
        stages: {},
        startedAt: Date.now(),
    };
    const note = (stage, err) => {
        report.stages[stage] = "failed: " + (err && err.message ? err.message : String(err));
        warnings.push(`${stage}: ${err && err.message ? err.message : String(err)}`);
        log(`[prometheus] stage failed: ${stage} ->`, err && err.message);
    };

    const content = beautify(src); // solves math a lot faster than search()

    if (/getgenv\(\)\[.+\] = function\(/.test(content)) {
        report.flavor = "25ms";
    }

    /** @type {Array<any>} */
    let output = [];

    let fileAst;
    try {
        fileAst = parse(content);
    } catch (err) {
        throw new Error("Unable to parse AST: " + err.message);
    }
    report.stages.parse = "ok";

    const State = state;

    // compound assigns (+=, -=, ...) -> plain assignments
    query(fileAst, "CompoundAssignmentStatement").forEach((stat) => {
        const { variable, op, value } = stat;
        Object.assign(stat, {
            type: "AssignmentStatement",
            variables: [variable],
            init: [{
                type: "BinaryExpression",
                operator: op,
                left: variable,
                right: value,
            }],
        });
    });

    // ---- locate the VM entry ("MainFunction") ------------------------------
    const MainFunctions = searchIs(fileAst, {
        type: "CallExpression",
        base: { type: "FunctionDeclaration" },
        arguments: [],
    });

    const VarargTable = simpleAst.varargTable();

    let MainFunction, EnvIdx;

    for (let f of MainFunctions) {
        if (f.arguments.find((lastArg) => is(lastArg, VarargTable))) {
            MainFunction = f;
            for (let i = 0; i < f.arguments.length; i++) {
                const arg = f.arguments[i];
                if (
                    is(arg, {
                        type: "LogicalExpression",
                        operator: "or",
                        left: { left: { name: "getfenv" } },
                    })
                ) {
                    EnvIdx = i;
                    break;
                }
            }
            break;
        }
    }

    if (!MainFunction) {
        throw new NotVmStyle("Unable to locate the Prometheus VM entry function");
    }

    const Env = MainFunction.base.parameters[EnvIdx];
    if (!Env) throw new NotVmStyle("Unable to find the Env parameter");

    let WhileStat, Pc, ReturnVar, Upvalues, FunctionParams, Unpack,
        Select = { type: "Identifier", name: "select" },
        StartOpc,
        Dispatchers = {};

    // unpack/select params
    {
        let Counter = 0;
        for (let Param of MainFunction.arguments) {
            if (is(Param, { type: "LogicalExpression", operator: "or", left: { name: "unpack" } }))
                Unpack = MainFunction.base.parameters[Counter];
            else if (is(Param, { name: "select" })) Select = MainFunction.base.parameters[Counter];
            Counter++;
        }

        const Body = MainFunction.base.body;
        const Last = Body[Body.length - 1];
        if (
            is(Last, {
                type: "ReturnStatement",
                arguments: [{
                    base: {
                        type: "CallExpression",
                        base: { type: "Identifier" },
                        arguments: [
                            { type: "NumericLiteral" },
                            { type: "TableConstructorExpression" },
                        ],
                    },
                }],
            })
        )
            StartOpc = Last.arguments[0].base.arguments[0].value;
    }

    // the VM interpreter loop
    for (let { parameters, body } of search(MainFunction, "FunctionDeclaration")) {
        const Param = parameters[0];
        const LastStat = body[body.length - 1],
            LastStat_2 = body[body.length - 2];

        if (
            is(LastStat, {
                type: "ReturnStatement",
                arguments: [{ type: "CallExpression", base: Unpack }],
            }) &&
            is(LastStat_2, {
                type: "AssignmentStatement",
                init: [{ type: "UnaryExpression", operator: "#" }],
                variables: [Param],
            })
        ) {
            ReturnVar = LastStat.arguments[0].arguments[0];
            Pc = Param;
            Upvalues = parameters[2];
            FunctionParams = parameters[1];

            for (let stat of body)
                if (stat.type == "WhileStatement") {
                    WhileStat = stat;
                    break;
                }
        }
    }

    if (!WhileStat) throw new NotVmStyle("Located VM entry but no interpreter loop found");

    let RegTable;
    try {
        ({ RegTable } = runStep("functions", MainFunction.base, Dispatchers));
        report.stages.functions = "ok";
    } catch (err) {
        RegTable = simpleAst.ident("Reg");
        note("functions", err);
    }

    const Options = { fork: report.flavor === "25ms" ? "25ms" : null, iterStats: [] };

    // ---- constant array (encrypted constants) ------------------------------
    try {
        output = await runStep("constarray", fileAst, output, State, Options);
        report.stages.constarray = "ok";
    } catch (err) {
        note("constarray", err);
    }

    // ---- control flow unfattening (the actual devirtualization) ------------
    try {
        const IfStat = search(WhileStat, "IfStatement")[0] || WhileStat;
        const data = runStep("uncff", IfStat, StartOpc, {
            pc: Pc,
            dispatchers: Dispatchers,
            returnVar: ReturnVar,
            env: Env,
            upv: Upvalues,
            params: FunctionParams,
            reg: RegTable,
        });
        for (let i of data) output.push(i);
        report.stages.uncff = "ok";
    } catch (err) {
        note("uncff", err);
    }

    try {
        runStep("repeatfix", output);
        report.stages.repeatfix = "ok";
    } catch (err) {
        note("repeatfix", err);
    }

    // ---- inline + cleanup ---------------------------------------------------
    const dontLocalify = new Set();
    setInlineOptions({ simplifyCalls: true, RegTable, Unpack: Unpack?.name });

    try {
        inline(output);
        report.stages.inline = "ok";
    } catch (err) {
        note("inline", err);
    }

    try {
        indexFixer(output);
        report.stages.indexFixer = "ok";
    } catch (err) {
        note("indexFixer", err);
    }

    try {
        require("./reversing/cleaner")(output, {
            Env,
            FunctionParams,
            RegTable,
            Parameters: { Select, Unpack },
        }, dontLocalify);
        report.stages.cleaner = "ok";
    } catch (err) {
        note("cleaner", err);
    }

    // ---- string decryption ---------------------------------------------------
    try {
        const s = performance.now();
        output = await runStep("decrypt", output, Options.iterStats, {
            upvalues: Upvalues,
            regtable: RegTable,
        }, State);
        report.stages.decrypt = `ok (${Math.floor(performance.now() - s)}ms)`;
    } catch (err) {
        note("decrypt", err);
    }

    try {
        indexCleaner(output, Env);
        report.stages.indexCleaner = "ok";
    } catch (err) {
        note("indexCleaner", err);
    }

    try {
        localify(output, dontLocalify);
        report.stages.localify = "ok";
    } catch (err) {
        note("localify", err);
    }

    try {
        indexFixer(output);
    } catch (err) {
        note("indexFixer#final", err);
    }

    const code = beautify(
        [
            {
                type: "LocalStatement",
                variables: [simpleAst.ident("Env")],
                init: [{ type: "CallExpression", base: simpleAst.ident("getfenv"), arguments: [] }],
            },
            {
                type: "LocalStatement",
                variables: [RegTable],
                init: [simpleAst.emptyTable()],
            },
        ].concat(output),
        { solveMath: false }
    );

    report.finishedAt = Date.now();
    report.durationMs = report.finishedAt - report.startedAt;
    report.warnings = warnings;
    report.lines = code.split("\n").length;

    return { code, report };
}

module.exports = { devirtualize, NotVmStyle };
