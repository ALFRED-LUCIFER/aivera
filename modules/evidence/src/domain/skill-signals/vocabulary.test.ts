import { describe, expect, it } from 'vitest';
import { canonicalizeToken, COMPETENCY_SKILLS, extractSkills, impliedSkills } from './vocabulary.ts';

const has = (text: string, ...skills: string[]) =>
  expect([...extractSkills(text)]).toEqual(expect.arrayContaining(skills));

describe('extractSkills', () => {
  it('canonicalises aliases: k8s, golang, Postgres and NodeJS', () => {
    const found = extractSkills('Needs k8s, golang and Postgres experience; NodeJS a plus');
    expect(found).toEqual(new Set(['Kubernetes', 'Go', 'PostgreSQL', 'Node.js']));
  });

  it('matches skills that end in a symbol: C++, C#, .NET and SQL', () => {
    has('Requires C++ and C# on .NET, plus SQL.', 'C++', 'C#', '.NET', 'SQL');
  });

  it('counts "Go" only as the capitalised standalone token, never prose, GO, Go-to-market or Go-live', () => {
    expect(extractSkills('Skills: Go, Rust, TypeScript').has('Go')).toBe(true);
    expect(extractSkills('Backend in Go/Rust (Go preferred).').has('Go')).toBe(true);
    expect(extractSkills('willing to go the extra mile; ready to GO live').has('Go')).toBe(false);
    expect(extractSkills('Own the Go-to-market strategy and Go-live support').has('Go')).toBe(false);
  });

  it('resolves lower-case mentions to canonical casing, and "Java" never swallows "JavaScript"', () => {
    has('familiar with graphql, pytorch and postgresql', 'GraphQL', 'PyTorch', 'PostgreSQL');
    expect(extractSkills('Expert in Java and AWS.')).toEqual(new Set(['Java', 'AWS']));
  });

  it('reads the testing, observability and AI/ML spellings', () => {
    has('Core Java, JUnit, Cucumber; TDD/BDD | Grafana, ELK, Splunk, CloudWatch', 'JUnit', 'Cucumber', 'TDD', 'BDD');
    has('Uses otel and pytest', 'OpenTelemetry', 'pytest');
    has('HuggingFace Transformers and sklearn', 'Hugging Face', 'scikit-learn');
    has('Large language models with retrieval-augmented generation', 'LLMs', 'RAG');
    has('Natural Language Processing', 'NLP');
  });

  it('stays off "small language models" and "natural language" prose', () => {
    expect(extractSkills('Experience with small language models on edge devices').has('LLMs')).toBe(false);
    expect(extractSkills('Answer natural language questions over the warehouse').has('NLP')).toBe(false);
  });

  it('reads fine-tuning only where it names the ML skill', () => {
    for (const text of [
      'Fine-tuning',
      'AI/ML: PyTorch, Hugging Face, Fine-tuning, RAG',
      '- **Fine-tuning** (LoRA, QLoRA)',
      'Experience fine-tuning LLMs for classification',
      'Experience with model fine-tuning, evaluation and deployment',
    ])
      expect(extractSkills(text).has('Fine-tuning'), text).toBe(true);
    for (const text of [
      'Fine-tuning the funnel to lift ROAS',
      'Fine-tuning PostgreSQL queries and indexes cut p95 latency by 40%',
      'Fine-tuning dbt models to cut warehouse spend',
      'Fine-tuning: dbt models to cut warehouse spend',
    ])
      expect(extractSkills(text).has('Fine-tuning'), text).toBe(false);
  });

  it('leaves out certifications and marketing terms, which a repository scan cannot detect', () => {
    expect(extractSkills('PMP, ITIL, SAFe, ABM and HubSpot')).toEqual(new Set());
  });

  it('returns an empty set for empty input', () => {
    expect(extractSkills('').size).toBe(0);
    expect(extractSkills(null).size).toBe(0);
  });
});

describe('canonicalizeToken', () => {
  it('maps aliases and display casing, and passes unknown tokens through unchanged (no umbrella alias)', () => {
    expect(canonicalizeToken('k8s')).toBe('Kubernetes');
    expect(canonicalizeToken('golang')).toBe('Go');
    expect(canonicalizeToken('graphql')).toBe('GraphQL');
    expect(canonicalizeToken('cloud')).toBe('cloud');
    expect(canonicalizeToken('SomeNicheFramework')).toBe('SomeNicheFramework');
  });

  it('reads Object.prototype names as unknown tokens', () => {
    expect(canonicalizeToken('constructor')).toBe('constructor');
    expect(canonicalizeToken('toString')).toBe('toString');
  });
});

describe('impliedSkills (AIV-P1-180)', () => {
  it('implies only skills the vocabulary knows under that exact name', () => {
    for (const skill of COMPETENCY_SKILLS.flatMap(([, skills]) => skills))
      expect([...extractSkills(skill)], skill).toEqual([skill]);
  });

  it('reads the QA tokens, and "k6" only as a token of its own', () => {
    expect(extractSkills('Load tests in k6 and JMeter; contracts in Pact')).toEqual(new Set(['k6', 'JMeter', 'Pact']));
    expect(extractSkills('sku k60, mk6, k6s and the impact of a compact design')).toEqual(new Set());
    expect(extractSkills('Azure Pipelines')).toEqual(new Set(['Azure Pipelines']));
  });

  it.each([
    ['Automated end-to-end and API test design', ['Playwright', 'Cypress', 'Postman']],
    ['Continuous Integration test management', ['GitHub Actions', 'Jenkins']],
    ['Performance testing', ['k6', 'JMeter', 'Gatling', 'Locust']],
    ['Contract testing', ['Pact']],
    ['Backend API development', ['Node.js', 'FastAPI', 'Spring']],
    ['Frontend engineering', ['React', 'Vue.js']],
    ['Mobile app development', ['React Native', 'Swift', 'Kotlin']],
    ['Data pipelines and ETL', ['Airflow', 'dbt', 'Spark']],
    ['Machine learning model development', ['PyTorch', 'scikit-learn', 'Jupyter']],
    ['Cloud infrastructure and monitoring', ['AWS', 'Prometheus']],
    ['Application security', ['Snyk', 'CodeQL']],
    ['Software development', ['Python', 'Go', 'TypeScript']],
  ])('%s implies %j', (name, skills) => {
    expect([...impliedSkills(name)]).toEqual(expect.arrayContaining(skills));
  });

  it('implies nothing from wording about people, payments or plans', () => {
    for (const name of [
      'Stakeholder communication',
      'Payment certification and test cards',
      'Test strategy and risk assessment',
    ])
      expect([...impliedSkills(name)], name).toEqual([]);
  });

  it('a text that names a skill implies none: the named ones are what is asked for', () => {
    for (const name of [
      'JavaScript or TypeScript programming',
      'Performance testing with k6',
      'Unit testing in C#',
      'Python backend development',
    ])
      expect([...impliedSkills(name)], name).toEqual([]);
  });

  it('"CI/CD" stands for the CI tools, unless the text names one', () => {
    expect([...impliedSkills('CI/CD pipelines for Python services')]).toEqual(
      expect.arrayContaining(['GitHub Actions', 'Jenkins']),
    );
    expect([...impliedSkills('CI/CD with Jenkins')]).toEqual([]);
  });

  it.each([
    'Responds promptly to incidents',
    'Container yard and port logistics',
    'Security clearance and site access',
    'Live streaming and video production',
    'Code quality and coding standards',
    'Medical coding accuracy',
    'Prompt response to customer queries',
    'Containers deployed to the yard on time',
  ])('implies nothing from everyday wording: %s', (name) => {
    expect([...impliedSkills(name)]).toEqual([]);
  });

  it.each([
    ['Prompting and evaluation of language models', 'LangChain'],
    ['Container orchestration', 'Kubernetes'],
    ['Containerised deployments', 'Docker'],
    ['Secure coding and vulnerability management', 'Snyk'],
    ['Event streaming and stream processing', 'Kafka'],
    ['Hands-on coding', 'Python'],
  ])('still reads the software sense: %s implies %s', (name, skill) => {
    expect(impliedSkills(name).has(skill)).toBe(true);
  });
});
