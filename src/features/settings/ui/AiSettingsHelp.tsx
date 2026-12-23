import { lang } from "../../../shared/lib/index.js";

const sections = [
	{
		title: "My models",
		rows: [
			["Choose a model",
				"Search by model or connection name. Click a model row to make it active. The selection is saved immediately."],
			["Model options",
				"Click the gear to view capabilities and change the display name. The context window limits how much text the model can process at once. Available options depend on the provider. Click Save to apply changes."],
			["Model unavailable",
				"Clear the search and click Refresh. If the model is still missing, test its connection or select another model."],
		],
	},
	{
		title: "AI connections",
		rows: [
			["Gemini",
				"Edit the Gemini connection to enter an API key. Leave the field empty to keep the key from .env."],
			["Local server",
				"Start Ollama or LM Studio and load a model. In Add connection, select the matching template, check the API address and save. If a connection already exists, use Test connection."],
			["OpenAI-compatible API",
				"Enter the API address and a key if required. Changing the address clears the saved key. If the server does not list a model, add its exact ID in the connection card."],
		],
	},
	{
		title: "Catalog",
		rows: [
			["Hugging Face",
				"Search by name or paste a repository URL. Select a GGUF variant and a destination folder. Check the file size and available disk space before downloading."],
			["GGUF library",
				"Expand Local GGUF files to add an existing file by path. Open a file card and choose a server under Use with a server. Follow the server instructions, then select the model in My models."],
			["Remove from library",
				"Remove from library keeps the file on disk. Delete from disk removes the downloaded file itself."],
		],
	},
	{
		title: "Prompts",
		rows: [
			["AI base prompt",
				"Under Apply to, choose global settings or a campaign. Campaign instructions are added to the global prompt. Leave them blank to use only the global instructions. Changes save automatically."],
			["Image prompt base style",
				"Describe the lighting, palette or art style. A campaign style replaces the global style. Clear it to restore the global style."],
			["Example for a campaign",
				"Describe each scene in two sentences. Include one sound and one detail the players can investigate. Keep the villain’s motives secret."],
		],
	},
] as const;

export default function AiSettingsHelp({ id }: { id: string }) {
	return (
		<article id={id} className="SettingsModal__help" aria-labelledby={id + "-title"} tabIndex={0}>
			<header>
				<h4 id={id + "-title"}>{lang.t("AI settings guide")}</h4>
				<p>{lang.t("Check a provider in Connections, then select a model in My models. To set the tone of the assistant’s replies, open Prompts.")}</p>
			</header>
			{sections.map(({ title, rows }) => (
				<section key={title}>
					<h5>{lang.t(title)}</h5>
					<dl>
						{rows.map(([label, text]) => (
							<div key={label}>
								<dt>{lang.t(label)}</dt>
								<dd>{lang.t(text)}</dd>
							</div>
						))}
					</dl>
				</section>
			))}
		</article>
	);
}
