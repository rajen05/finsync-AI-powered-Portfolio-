import { runGeminiTask } from './geminiClient';

// The assistant's system prompt and the Gemini API key live on the server
// (api/gemini.ts). This class only keeps the conversation history.

interface Message {
  role: 'user' | 'assistant';
  content: string;
}

export class AIAssistantService {
  private conversationHistory: Message[] = [];

  isAvailable(): boolean {
    // Availability is decided by the server; if Gemini isn't configured there,
    // sendMessage fails with a clear error.
    return true;
  }

  async sendMessage(message: string): Promise<string> {
    try {
      // Add user message to history
      this.conversationHistory.push({ role: 'user', content: message });

      const response = await runGeminiTask('chat', {
        // The server keeps the last 20 messages; send only those.
        messages: this.conversationHistory.slice(-20),
      });

      const text = response || 'I apologize, but I could not generate a response. Please try again.';

      // Add assistant response to history
      this.conversationHistory.push({ role: 'assistant', content: text });

      return text;
    } catch (error: any) {
      console.error('AI Assistant error:', error);
      if (error.message?.includes('429') || error.message?.includes('rate limit')) {
        throw new Error('Rate limit exceeded. Please wait a moment and try again.');
      }
      throw new Error('Failed to get response from AI Assistant. Please try again.');
    }
  }

  getHistory(): Message[] {
    return this.conversationHistory;
  }

  resetChat() {
    this.conversationHistory = [];
  }
}

export const aiAssistant = new AIAssistantService();
