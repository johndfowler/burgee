/* Widely used package names, pinned in the source so look-alike checks need no network and give the same answer
   every run. Hand-picked on 2026-12-14 from names that are broadly known in each ecosystem; this is not a download
   ranking and is not fetched or updated at run time. A name on a list is never a look-alike of itself, so close pairs
   that are both real (redis and redux, mysql and mysql2, react and preact, eslint and tslint, scipy and scapy) are both listed. Pure data: no I/O.
   Changing a list changes what burgee flags; the drill (supply-chain-installs.json) pins the look-alike cases. */

export const POPULAR_NPM: readonly string[] = [
  "react", "react-dom", "preact", "vue", "svelte", "angular", "next", "nuxt", "express", "koa", "fastify", "hapi",
  "lodash", "underscore", "ramda", "axios", "request", "node-fetch", "got", "superagent", "undici", "ky",
  "chalk", "colors", "commander", "yargs", "minimist", "inquirer", "ora", "debug", "dotenv", "uuid", "nanoid",
  "moment", "dayjs", "luxon", "date-fns", "async", "bluebird", "rxjs", "zod", "joi", "yup", "ajv",
  "typescript", "eslint", "tslint", "prettier", "webpack", "rollup", "vite", "vitest", "esbuild", "parcel", "babel-core",
  "jest", "mocha", "chai", "sinon", "nock", "supertest", "cypress", "playwright", "puppeteer", "jsdom", "cheerio",
  "mongoose", "mongodb", "mysql", "mysql2", "pg", "redis", "ioredis", "redux", "mobx", "sequelize", "prisma",
  "knex", "typeorm", "sqlite3", "graphql", "apollo-server", "socket.io", "ws", "cors", "helmet", "morgan",
  "body-parser", "cookie-parser", "multer", "passport", "jsonwebtoken", "bcrypt", "bcryptjs", "crypto-js",
  "glob", "rimraf", "mkdirp", "fs-extra", "chokidar", "semver", "cross-env", "concurrently", "nodemon", "pm2",
  "tslib", "core-js", "classnames", "styled-components", "tailwindcss", "postcss", "autoprefixer", "sass", "less",
  "jquery", "bootstrap", "d3", "three", "chart.js", "electron", "openai", "langchain", "ethers", "web3",
  "yaml", "js-yaml", "xml2js", "marked", "markdown-it", "highlight.js", "handlebars", "ejs", "pug", "mustache",
  "winston", "pino", "bunyan", "form-data", "qs", "querystring", "path-to-regexp", "immer", "zustand", "swr",
  "formik", "react-router", "react-router-dom", "react-redux", "clsx", "lru-cache", "ms", "kleur",
  "picocolors", "execa", "cross-spawn", "shelljs", "tar", "archiver", "adm-zip", "sharp", "jimp", "canvas",
  "nodemailer", "twilio", "stripe", "aws-sdk", "firebase", "firebase-admin", "googleapis", "discord.js",
];

export const POPULAR_PYPI: readonly string[] = [
  "requests", "urllib3", "httpx", "aiohttp", "certifi", "idna", "charset-normalizer", "six", "setuptools", "wheel",
  "pip", "numpy", "pandas", "scipy", "matplotlib", "seaborn", "scikit-learn", "tensorflow", "torch", "keras",
  "transformers", "datasets", "tokenizers", "openai", "anthropic", "langchain", "pydantic", "fastapi", "flask",
  "django", "starlette", "uvicorn", "gunicorn", "celery", "redis", "sqlalchemy", "psycopg2", "psycopg2-binary",
  "pymysql", "pymssql", "pymongo", "boto3", "botocore", "s3transfer", "awscli", "google-cloud-storage", "azure-storage-blob",
  "pyyaml", "toml", "tomli", "jinja2", "markupsafe", "click", "typer", "rich", "colorama", "tqdm", "python-dotenv",
  "python-dateutil", "pytz", "attrs", "cryptography", "pyjwt", "bcrypt", "paramiko", "pyopenssl", "pillow",
  "opencv-python", "beautifulsoup4", "lxml", "selenium", "playwright", "scrapy", "scapy", "pytest", "pytest-cov", "mock",
  "coverage", "tox", "black", "flake8", "pylint", "mypy", "isort", "ruff", "poetry", "virtualenv", "pipenv",
  "jupyter", "notebook", "ipython", "ipykernel", "protobuf", "grpcio", "websockets", "werkzeug", "itsdangerous",
  "docker", "kubernetes", "ansible", "fabric", "networkx", "sympy", "statsmodels", "xgboost", "lightgbm", "nltk",
  "spacy", "gensim", "simplejson", "ujson", "orjson", "packaging", "pyparsing", "filelock", "platformdirs",
  "typing-extensions", "zipp", "importlib-metadata", "jsonschema", "pyarrow", "polars", "dask", "streamlit", "gradio",
];
