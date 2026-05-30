module.exports = {
    testEnvironment: "node",
    coveragePathIgnorePatterns: ["/node_modules/"],
    testMatch: ["**/*.test.js"],
    collectCoverageFrom: [
        "sockets/**/*.js",
        "controllers/**/*.js",
        "!**/*.test.js",
        "!**/node_modules/**",
    ],
    coverageThreshold: {
        global: {
            branches: 80,
            functions: 80,
            lines: 80,
            statements: 80,
        },
    },
};
