// Adapted from MIT-licensed code, © 2026 Santiago Fernández de Valderrama. Licence text: THIRD_PARTY_NOTICES.md.
//
// The engineering skill vocabulary and its canonical names (AIV-P1-072). Exact aliases only: no umbrella alias, so
// "cloud" in a README never means AWS. Certifications and marketing terms are left out on purpose: a repository file
// scan cannot detect them, so they grade UNABLE TO VERIFY. What a competency's wording asks for without naming a tool
// ("Performance testing") is COMPETENCY_SKILLS below, kept apart from the spellings.

// prettier-ignore
const SKILL_TOKENS = [
  // Languages
  'JavaScript', 'TypeScript', 'Python', 'Ruby', 'Java', 'Golang', 'Rust', 'PHP',
  'Kotlin', 'Swift', 'Scala', 'Elixir', 'C\\+\\+', 'C#', '\\.NET', 'SQL',
  // Frameworks
  'React Native', 'React', 'Angular', 'Vue\\.?js', 'Svelte', 'Next\\.?js',
  'Django', 'Flask', 'FastAPI', 'Rails', 'Laravel', 'Symfony', 'Spring',
  'Node\\.?js', 'NodeJS', 'NestJS', 'Flutter',
  // Data stores
  'MongoDB', 'MySQL', 'PostgreSQL', 'Postgres', 'Redis', 'Elasticsearch',
  'Snowflake', 'BigQuery', 'Databricks', 'DynamoDB', 'Cassandra',
  // APIs and messaging
  'GraphQL', 'gRPC', 'Kafka', 'RabbitMQ',
  // Cloud and infrastructure
  'AWS', 'GCP', 'Azure Pipelines', 'Azure', 'Docker', 'Kubernetes', 'k8s', 'Terraform',
  'Bicep', 'Pulumi', 'CloudFormation',
  'Ansible', 'Helm', 'Jenkins', 'GitHub Actions', 'GitLab CI', 'CircleCI', 'CI/CD',
  'Prometheus', 'Grafana', 'Datadog', 'Supabase', 'Inngest',
  // Data, ML and AI
  'PyTorch', 'TensorFlow', 'scikit-learn', 'Pandas', 'NumPy', 'Spark',
  'Airflow', 'dbt', 'MLOps', 'MLflow', 'LangChain', 'LlamaIndex',
  'Hugging Face', 'RAG', 'LLMs?', 'Prompt Engineering',
  'Computer Vision', 'NLP', 'Function Calling', 'Tool Calling',
  'HuggingFace', 'sklearn', 'OpenAI', 'Jupyter',
  'Retrieval-Augmented Generation', 'Retrieval Augmented Generation',
  'Large Language Models?', 'Natural Language Processing',
  // Testing
  'JUnit', 'TestNG', 'NUnit', 'xUnit', 'MSTest', 'Cucumber', 'Mockito',
  'Jest', 'pytest', 'Selenium', 'Playwright', 'Cypress', 'Karate', 'Postman',
  'TDD', 'BDD', 'Vitest', 'Mocha', 'WebdriverIO', 'Appium', 'k6', 'JMeter', 'Gatling',
  'Locust', 'Pact', 'REST Assured', 'SuperTest', 'axe-core',
  // Security scanning
  'Snyk', 'Trivy', 'SonarQube', 'Semgrep', 'CodeQL', 'Dependabot', 'OWASP ZAP',
  // Observability
  'OpenTelemetry', 'OTel', 'ELK', 'Splunk', 'CloudWatch',
];

// (?<!\w) and (?!\w) instead of \b, which fails at symbol edges (C++, C#, .NET).
const SKILL_PATTERN = new RegExp(`(?<!\\w)(?:${SKILL_TOKENS.join('|')})(?!\\w)`, 'gi');

// "Go" is an everyday word: only the exact capitalised token counts, and not "Go-to-market" or "Go-live".
const GO_PATTERN = /(?<!\w)Go(?![\w-])/;

// Fine-tuning counts only where it names the ML skill: a list entry of its own, "model(s)" right beside it, or a model
// skill on the same line. "Fine-tuning PostgreSQL queries" is everyday work.
const FINE_TUNING = /(?<!\w)fine[- ]?tuning(?!\w)/i;
const MODEL_FINE_TUNING = /(?<!\w)models?\s+fine[- ]?tuning(?!\w)|(?<!\w)fine[- ]?tuning\s+(?:of\s+)?models?(?!\w)/i;
// Captured, so split() keeps each separator; a piece closed by a colon is a label, not an entry.
const LIST_SEPARATOR = /([,;:|/()[\]"•·])/;
const FINE_TUNING_ENTRY = /^(?:[-*+]\s+)?[*_]*fine[- ]?tuning[*_.]*$/i;
// prettier-ignore
const MODEL_SKILLS = new Set([
  'PyTorch', 'TensorFlow', 'scikit-learn', 'MLOps', 'MLflow', 'LangChain',
  'LlamaIndex', 'Hugging Face', 'RAG', 'LLMs', 'Prompt Engineering', 'Computer Vision', 'NLP',
]);

/** Lower case → display casing, from the tokens with their regex syntax stripped ('Vue\\.?js' → 'Vue.js'). */
const DISPLAY = new Map(
  SKILL_TOKENS.map((t) => {
    const display = t.replace(/\\/g, '').replace(/\?/g, '');
    return [display.toLowerCase(), display];
  }),
);

/** Spellings of the same skill only. */
const ALIASES = new Map(
  Object.entries({
    k8s: 'Kubernetes',
    golang: 'Go',
    postgres: 'PostgreSQL',
    nodejs: 'Node.js',
    'node.js': 'Node.js',
    vuejs: 'Vue.js',
    'vue.js': 'Vue.js',
    nextjs: 'Next.js',
    'next.js': 'Next.js',
    llm: 'LLMs',
    llms: 'LLMs',
    finetuning: 'Fine-tuning',
    'fine-tuning': 'Fine-tuning',
    'fine tuning': 'Fine-tuning',
    'github actions': 'GitHub Actions',
    'gitlab ci': 'GitLab CI',
    'ci/cd': 'CI/CD',
    'hugging face': 'Hugging Face',
    huggingface: 'Hugging Face',
    'react native': 'React Native',
    'prompt engineering': 'Prompt Engineering',
    'computer vision': 'Computer Vision',
    'scikit-learn': 'scikit-learn',
    sklearn: 'scikit-learn',
    'c++': 'C++',
    'c#': 'C#',
    '.net': '.NET',
    nlp: 'NLP',
    rag: 'RAG',
    sql: 'SQL',
    aws: 'AWS',
    gcp: 'GCP',
    grpc: 'gRPC',
    dbt: 'dbt',
    mlops: 'MLOps',
    mlflow: 'MLflow',
    otel: 'OpenTelemetry',
    'large language model': 'LLMs',
    'large language models': 'LLMs',
    'retrieval-augmented generation': 'RAG',
    'retrieval augmented generation': 'RAG',
    'natural language processing': 'NLP',
  }),
);

/**
 * The canonical name of one token ('k8s' → 'Kubernetes', 'graphql' → 'GraphQL'); an unknown token comes back
 * unchanged. `languageOf` resolves a bare extension-named language ('go' → 'Go') given explicitly as a target.
 */
export function canonicalizeToken(token: string, languageOf?: (key: string) => string | undefined): string {
  const key = token.toLowerCase();
  return ALIASES.get(key) ?? DISPLAY.get(key) ?? languageOf?.(key) ?? token;
}

function listsFineTuning(line: string): boolean {
  const parts = line.split(LIST_SEPARATOR);
  for (let i = 0; i < parts.length; i += 2)
    if (parts[i + 1] !== ':' && FINE_TUNING_ENTRY.test((parts[i] ?? '').trim())) return true;
  return false;
}

function mentionsFineTuning(text: string): boolean {
  return text
    .split('\n')
    .some(
      (line) =>
        FINE_TUNING.test(line) &&
        (MODEL_FINE_TUNING.test(line) ||
          listsFineTuning(line) ||
          [...line.matchAll(SKILL_PATTERN)].some((m) => MODEL_SKILLS.has(canonicalizeToken(m[0])))),
    );
}

/** The canonical skills a free text names. Matching fixed patterns is all it does with the text. */
export function extractSkills(text: string | null | undefined): Set<string> {
  const found = new Set<string>();
  if (!text) return found;
  for (const m of text.matchAll(SKILL_PATTERN)) found.add(canonicalizeToken(m[0]));
  if (GO_PATTERN.test(text)) found.add('Go');
  if (mentionsFineTuning(text)) found.add('Fine-tuning');
  return found;
}

// prettier-ignore
const LANGUAGES = [
  'JavaScript', 'TypeScript', 'Python', 'Java', 'Go', 'Rust', 'Ruby', 'PHP', 'Kotlin', 'Swift', 'Scala', 'Elixir',
  'C++', 'C#',
];
const CI_SKILLS = ['GitHub Actions', 'GitLab CI', 'Jenkins', 'CircleCI', 'Azure Pipelines'];

/**
 * What a competency's wording asks for when it names a kind of work and no tool (AIV-P1-180): phrase → the vocabulary
 * skills that would show it. It only chooses which skills to look for; a grade still rests on what the repository's
 * files show, and an implied skill the repository does not show is not graded at all.
 */
// prettier-ignore
export const COMPETENCY_SKILLS: [RegExp, string[]][] = [
  // QA and test automation
  [/\b(?:end[- ]to[- ]end|e2e|ui|browser|regression)\b[^.\n]{0,40}\btest|\btest automation\b|\bautomated test/i,
    ['Playwright', 'Cypress', 'Selenium', 'WebdriverIO']],
  [/\bapi[- ](?:test|automation)|\btest(?:ing|s)? (?:of |for )?(?:rest )?apis?\b/i,
    ['Playwright', 'Postman', 'REST Assured', 'SuperTest', 'Karate']],
  [/\bunit[- ]test|\btest[- ]driven\b/i, ['Jest', 'Vitest', 'Mocha', 'pytest', 'JUnit', 'TestNG', 'NUnit', 'xUnit']],
  [/\b(?:performance|load|stress)[- ]test/i, ['k6', 'JMeter', 'Gatling', 'Locust']],
  [/\bcontract[- ]test/i, ['Pact']],
  [/\baccessibility\b|\ba11y\b|\bwcag\b/i, ['axe-core']],
  [/\bmobile\b[^.\n]{0,30}\btest/i, ['Appium']],
  // DevOps, SRE and cloud
  [/\bcontinuous (?:integration|delivery|deployment)\b|\bci\b|\b(?:build|deployment|release) pipelines?\b/i,
    CI_SKILLS],
  [/\binfrastructure[- ]as[- ]code\b|\biac\b|\bprovisioning\b/i,
    ['Terraform', 'Bicep', 'Pulumi', 'CloudFormation', 'Ansible']],
  [/\bcontaineri[sz]|\bcontainers?\b[^.\n]{0,30}\b(?:orchestration|images?|runtimes?|platforms?)\b/i,
    ['Docker', 'Kubernetes', 'Helm']],
  [/\bmonitoring\b|\bobservability\b|\balerting\b/i,
    ['Prometheus', 'Grafana', 'Datadog', 'OpenTelemetry', 'ELK', 'Splunk', 'CloudWatch']],
  [/\bcloud\b/i, ['AWS', 'GCP', 'Azure']],
  // Security
  [/\b(?:application|software|code|cloud|api|web) security\b|\bsecure coding\b|\bvulnerabilit|\bsast\b|\bdast\b|\bdevsecops\b/i,
    ['Snyk', 'Trivy', 'SonarQube', 'Semgrep', 'CodeQL', 'Dependabot', 'OWASP ZAP']],
  // Back end
  [/\bback[- ]?end\b|\bmicroservices?\b|\b(?:rest|web) apis?\b|\bapi (?:design|development)\b/i,
    ['Node.js', 'NestJS', 'Django', 'Flask', 'FastAPI', 'Spring', 'Rails', 'Laravel', '.NET', 'GraphQL', 'gRPC']],
  [/\bdatabases?\b|\bdata model/i,
    ['PostgreSQL', 'MySQL', 'MongoDB', 'Redis', 'SQL', 'DynamoDB', 'Cassandra', 'Elasticsearch']],
  [/\bmessag(?:e|ing) (?:queue|broker)|\bevent[- ]driven\b|\bevent streaming\b|\bstream processing\b/i,
    ['Kafka', 'RabbitMQ']],
  // Front end and mobile
  [/\bfront[- ]?end\b|\bweb (?:ui|interface|application)s?\b|\buser interfaces?\b/i,
    ['React', 'Angular', 'Vue.js', 'Svelte', 'Next.js', 'TypeScript', 'JavaScript']],
  [/\bmobile\b|\bios\b|\bandroid\b/i, ['React Native', 'Flutter', 'Swift', 'Kotlin']],
  // Data engineering
  [/\bdata (?:engineering|pipelines?|warehous\w*|transformation)\b|\betl\b|\belt\b/i,
    ['Spark', 'Airflow', 'dbt', 'Kafka', 'Snowflake', 'BigQuery', 'Databricks', 'SQL', 'Pandas']],
  // ML and AI engineering
  [/\bmachine learning\b|\bml\b|\bdeep learning\b|\bmodel (?:training|development)\b|\bdata science\b/i,
    ['PyTorch', 'TensorFlow', 'scikit-learn', 'Pandas', 'NumPy', 'Jupyter', 'MLflow', 'Hugging Face']],
  [/\bllms?\b|\bgenerative ai\b|\bgen ?ai\b|\bai (?:engineering|agents?|applications?)\b|\blanguage models?\b|\bprompting\b|\bprompt (?:engineering|design)\b/i,
    ['LangChain', 'LlamaIndex', 'OpenAI', 'Hugging Face', 'PyTorch']],
  // General software work
  [/\bprogramming\b|\bhands[- ]on coding\b|\bcoding (?:skills?|ability|proficiency)\b|\bsoftware (?:development|engineering)\b/i,
    LANGUAGES],
];

/**
 * The skills a competency's wording implies without naming them. A text that names any skill implies none: "Unit
 * testing in C#" asks for C#, and a Jest suite is not evidence of it (AGENTS.md 1.6). The one exception is the `CI/CD`
 * token, which no file shows by that name: it stands for the CI tools unless the text names one of them.
 */
export function impliedSkills(text: string): Set<string> {
  const named = extractSkills(text);
  const implied = new Set<string>();
  if (named.delete('CI/CD') && !CI_SKILLS.some((s) => named.has(s))) for (const s of CI_SKILLS) implied.add(s);
  if (named.size) return implied;
  for (const [phrase, skills] of COMPETENCY_SKILLS) if (phrase.test(text)) for (const s of skills) implied.add(s);
  return implied;
}
