// ensures runtime dirs exist
const fs = require("fs");
const path = require("path");

function ensure() {
    for (const dir of ["cache", "data"]) {
        fs.mkdirSync(path.join(__dirname, "..", dir), { recursive: true });
    }
}

module.exports = { ensure };
