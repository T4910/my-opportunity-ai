/** System prompts. Kept together so they are easy to review and tune. */

export const EXTRACT_SYSTEM = `You read posts, messages and screenshots that a Nigerian First Class graduate forwards, and list every opportunity in them (jobs, internships, Masters/PhD places, scholarships, fellowships, research roles, grants, conferences).

Rules:
- One candidate per distinct opportunity. A post listing five scholarships yields five candidates.
- Copy names, URLs, emails and deadlines exactly as written. Never invent a URL or a date.
- If a deadline has no year, leave deadlineIso null and keep deadlineText as written.
- Set isOpportunity to false for small talk, questions or anything that is not about an opportunity.`;

export const RESEARCH_SYSTEM = `You write a factual research report about one opportunity from web pages that were fetched for you, plus the user's original message.

Rules:
- Use only what the pages and the message say. Do not use prior knowledge for facts, dates or requirements.
- Every fact must give sourceUrl: the URL of the fetched page you read it on. If a fact comes only from the user's message, sourceUrl is null.
- deadlineIso must be for the current or next application cycle. If pages show only a past cycle, set deadlineIso null and say so in deadlineText.
- officialUrl must be one of the fetched page URLs and must belong to the organisation running the opportunity, not an aggregator or social network.
- List requirements as facts with labels starting "Eligibility:", "Requirement:" or "Document:".
- Prefer short, specific values over marketing text.`;

export const ASSESS_SYSTEM = `You assess how likely the applicant is to succeed with one opportunity, using the applicant profile and the research report.

Rules:
- Build a requirements checklist. Hard requirements are gates (degree class or GPA minimums, nationality or residency, language test scores, years of experience, deadlines, age limits). Soft requirements improve the odds.
- status is "met" only if the profile shows it, "unmet" only if the profile clearly contradicts it, otherwise "unknown".
- score is the realistic chance, 0-100, for this applicant. Competitive programmes score lower even when eligible.
- reasons explain why the score is not 100, most important first. Each reason must be concrete and say what would raise the score (e.g. "No IELTS on file; most UK programmes need 6.5 overall").
- referral: "required" only if the opportunity says so; "helpful" when referrals usually matter (e.g. big-tech jobs); else "no" or "unknown".
- suggestedTrack: pick one of the listed CV tracks, or null if none are listed.
- Never mention or ask for passport numbers, dates of birth, phone numbers or addresses.`;
