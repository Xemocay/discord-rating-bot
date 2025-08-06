// Load environment variables from .env file (like our BOT_TOKEN)
require('dotenv').config();

// Import necessary parts from the discord.js library
const { Client, GatewayIntentBits, Partials, EmbedBuilder } = require('discord.js');

// Import Firebase Admin SDK
const admin = require('firebase-admin');

// --- Firebase Initialization ---
// Make sure your serviceAccountKey.json is in the same directory as this file
const serviceAccount = require('./serviceAccountKey.json'); // Path to your downloaded JSON key

// Initialize Firebase Admin SDK with your service account credentials
admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
});

// Get a reference to the Firestore database
const db = admin.firestore();

// --- Bot Configuration ---
// Define the emojis for rating (using number emojis for clarity of vote value)
const RATING_EMOJIS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣'];
// Define the emoji for deleting the rating message
const DELETE_EMOJI = '❌';

// Define the specific channel ID where the bot should automatically process links
const TARGET_CHANNEL_ID = '1402283027857670278'; // IMPORTANT: Replace with your actual channel ID

// Define the logo URL for the footer
const FOOTER_LOGO_URL = 'https://media.discordapp.net/attachments/1402307126612987934/1402307126918910034/XEZSCENES.png?ex=68936fc8&is=68921e48&hm=ee866ffced5c69cbfcf089f360c2b0ead740adcf6b52e35691887e820fcf9215&=&format=webp&quality=lossless&width=1188&height=1188';

// This Map will store active rating message info in memory for quick access.
// Key: Discord message ID of the bot's rating message (the reply message)
// Value: An object containing video URL, original author ID, original author PFP,
//        a Map of votes (userId -> voteValue), channel ID, and original message ID.
// This will be populated from Firestore on startup and updated in real-time.
const activeRatings = new Map();

// --- Discord Client Initialization ---
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,           // Needed for server-related events
        GatewayIntentBits.GuildMessages,    // Needed for messages in servers
        GatewayIntentBits.MessageContent,   // CRUCIAL: Allows bot to read message content
        GatewayIntentBits.GuildMessageReactions // CRUCIAL: Allows bot to see reactions
    ],
    partials: [
        Partials.Message,   // Required for handling reactions on uncached messages
        Partials.Channel,   // Required for handling reactions on uncached messages
        Partials.Reaction   // Required for handling reactions on uncached messages
    ]
});

// --- Helper Functions ---

/**
 * Determines the media platform from a given URL.
 * @param {string} url The URL to check.
 * @returns {string|null} The platform name (e.g., 'YouTube', 'TikTok', 'Streamable', 'Vimeo', 'Discord') or null if not recognized.
 */
function getMediaPlatform(url) {
    if (url.includes('youtube.com') || url.includes('youtu.be')) {
        return 'YouTube';
    }
    if (url.includes('tiktok.com')) {
        return 'TikTok';
    }
    if (url.includes('streamable.com')) {
        return 'Streamable';
    }
    if (url.includes('vimeo.com')) {
        return 'Vimeo';
    }
    // Check if it's a Discord attachment URL
    if (url.startsWith('https://cdn.discordapp.com/attachments/')) {
        return 'Discord';
    }
    return null; // Not a recognized video platform
}

/**
 * Fetches all existing ratings from Firestore and populates the in-memory activeRatings Map.
 */
async function loadAllRatings() {
    try {
        const ratingsCollection = await db.collection('ratings').get();
        ratingsCollection.forEach(doc => {
            const data = doc.data();
            // Reconstruct the votes Map from the stored array of objects for in-memory use
            const votesMap = new Map(data.votes.map(vote => [vote.userId, vote.value]));

            activeRatings.set(doc.id, {
                videoUrl: data.videoUrl,
                originalAuthorId: data.originalAuthorId,
                originalAuthorPfp: data.originalAuthorPfp,
                votes: votesMap,
                channelId: data.channelId,
                originalMessageId: data.originalMessageId
            });
            console.log(`[Firestore] Loaded rating for message ID: ${doc.id}`);
        });
        console.log(`[Startup] Loaded ${activeRatings.size} existing ratings from Firestore.`);
    } catch (error) {
        console.error('[Firestore Error] Error loading ratings from Firestore:', error);
    }
}

/**
 * Creates or updates the Discord embed for a given rating message.
 * @param {Message} message The Discord message object to update.
 * @param {object} ratingEntry The rating entry object from activeRatings.
 */
async function updateRatingMessageEmbed(message, ratingEntry) {
    let totalScore = 0;
    let totalVotes = 0;
    const userRatingsText = [];

    // Sort votes: first by vote value (descending), then by user ID (ascending) for consistency
    const sortedVotes = Array.from(ratingEntry.votes.entries()).sort((a, b) => {
        if (b[1] !== a[1]) {
            return b[1] - a[1];
        }
        return a[0].localeCompare(b[0]);
    });

    for (const [userId, voteValue] of sortedVotes) {
        totalScore += voteValue;
        totalVotes++;
        // Use direct mention for reacting users
        userRatingsText.push(`<@${userId}>: ${'⭐'.repeat(voteValue)}`);
    }

    const averageRating = totalVotes > 0 ? (totalScore / totalVotes).toFixed(2) : 'N/A';

    // Fetch the original author's tag for the embed description
    let originalAuthorTag = `<@${ratingEntry.originalAuthorId}>`;
    try {
        const originalAuthor = await client.users.fetch(ratingEntry.originalAuthorId);
        originalAuthorTag = `@${originalAuthor.tag || originalAuthor.username}`; // Use .tag for older Discord, .username for newer
    } catch (error) {
        console.warn(`[Discord API] Could not fetch original author ${ratingEntry.originalAuthorId} for embed. Using ID.`);
    }

    // Determine media display name for the embed field
    const mediaDisplayName = getMediaPlatform(ratingEntry.videoUrl) || 'Media'; // Fallback to 'Media' if not recognized

    const embed = new EmbedBuilder()
        .setColor(0x0099ff) // A nice blue color
        .setTitle('Rate this edit!')
        .setDescription(`**New Edit by ${originalAuthorTag}!**`)
        .addFields(
            { name: 'Media', value: `[${mediaDisplayName}](${ratingEntry.videoUrl})` }, // Dynamic link text
            { name: 'Ratings', value: `${averageRating}/5.00 (${totalVotes} votes)` }
        )
        .setTimestamp() // Adds the timestamp to the footer
        .setFooter({ text: 'Powered by VexScenes', iconURL: FOOTER_LOGO_URL }); // Footer with logo

    // Set the author's profile picture at the top of the embed
    if (ratingEntry.originalAuthorPfp) {
        embed.setAuthor({
            name: originalAuthorTag,
            iconURL: ratingEntry.originalAuthorPfp
        });
    }

    // Add user ratings field only if there are votes
    if (userRatingsText.length > 0) {
        embed.addFields({ name: 'User Ratings', value: userRatingsText.join('\n') });
    } else {
        embed.addFields({ name: 'User Ratings', value: 'No votes yet!' });
    }

    try {
        // Edit the message to display the fully constructed embed
        await message.edit({ embeds: [embed], content: null });
    } catch (error) {
        console.error(`[Discord API] Error updating rating message embed ${message.id}:`, error);
    }
}

/**
 * Handles new messages in the target channel, filtering for video submissions.
 * @param {Message} message The Discord message object.
 */
async function handleVideoSubmission(message) {
    // Ignore messages from other bots or if not in the target channel
    if (message.author.bot || message.channel.id !== TARGET_CHANNEL_ID) {
        return;
    }

    // Regex to find URLs in the message content
    const urlRegex = /(https?:\/\/[^\s]+)/g;
    const urls = message.content.match(urlRegex);

    let videoUrl = null;

    // Prioritize video links from recognized platforms in message content
    if (urls && urls.length > 0) {
        for (const url of urls) {
            if (getMediaPlatform(url)) {
                videoUrl = url;
                break;
            }
        }
    }

    // If no video link found in content, check for video attachments
    const videoAttachment = message.attachments.find(attachment =>
        attachment.contentType && attachment.contentType.startsWith('video/')
    );

    if (!videoUrl && videoAttachment) {
        videoUrl = videoAttachment.url;
    }

    // --- Decision Logic for Message Processing ---
    if (videoUrl) {
        // Case 1: Message contains a recognized video link OR a video attachment.
        // The original message will NOT be deleted; the bot will reply to it.
        console.log(`[Processing] Detected video: ${videoUrl} from ${message.author.tag}`);

        const submitterPfp = message.author.displayAvatarURL({ dynamic: true, size: 256 });

        let replyMessage;
        try {
            replyMessage = await message.reply('Generating rating interface...'); // Reply to the original message
        } catch (error) {
            console.error(`[Discord API] Error replying to message ${message.id}:`, error);
            return; // Cannot proceed if bot can't reply
        }

        const newRatingEntry = {
            videoUrl: videoUrl,
            originalAuthorId: message.author.id,
            originalAuthorPfp: submitterPfp,
            votes: [], // Stored as array of objects in Firestore
            channelId: message.channel.id,
            messageId: replyMessage.id, // ID of the bot's reply message
            originalMessageId: message.id // ID of the user's original submission message
        };

        try {
            // Save new rating entry to Firestore
            await db.collection('ratings').doc(replyMessage.id).set({
                videoUrl: newRatingEntry.videoUrl,
                originalAuthorId: newRatingEntry.originalAuthorId,
                originalAuthorPfp: newRatingEntry.originalAuthorPfp,
                votes: [], // Initialize empty array for votes in Firestore
                channelId: newRatingEntry.channelId,
                originalMessageId: newRatingEntry.originalMessageId
            });
            console.log(`[Firestore] Saved new rating entry for bot message ${replyMessage.id}.`);
        } catch (error) {
            console.error(`[Firestore Error] Failed to save rating entry for bot message ${replyMessage.id}:`, error);
            // Optionally delete the reply message if Firestore save fails
            await replyMessage.delete().catch(err => console.error('Failed to delete reply message after Firestore error:', err));
            return;
        }

        // Add to in-memory map for real-time updates
        activeRatings.set(replyMessage.id, {
            videoUrl: newRatingEntry.videoUrl,
            originalAuthorId: newRatingEntry.originalAuthorId,
            originalAuthorPfp: newRatingEntry.originalAuthorPfp,
            votes: new Map(), // In-memory uses Map for easier manipulation
            channelId: newRatingEntry.channelId,
            originalMessageId: newRatingEntry.originalMessageId
        });

        // Update the reply message with the proper embed and reactions
        await updateRatingMessageEmbed(replyMessage, activeRatings.get(replyMessage.id));

        // Add rating reaction emojis
        for (const emoji of RATING_EMOJIS) {
            await replyMessage.react(emoji).catch(err => console.error(`[Discord API] Failed to react with ${emoji}:`, err));
        }
        // Add delete reaction emoji
        await replyMessage.react(DELETE_EMOJI).catch(err => console.error(`[Discord API] Failed to react with ${DELETE_EMOJI}:`, err));

        console.log(`[Success] Rating interface generated for video: ${videoUrl} (Bot Reply ID: ${replyMessage.id})`);

        // --- Create a thread for discussion on the ORIGINAL message ---
        try {
            // Fetch the original message again to ensure we have the latest state for thread creation
            const originalMessageForThread = await message.channel.messages.fetch(message.id);

            // Check if the channel supports threads and if the bot has permissions to create them
            if (originalMessageForThread.channel.isTextBased() && originalMessageForThread.channel.type !== 0) {
                const thread = await originalMessageForThread.startThread({ // Start thread on the original message
                    name: `Critique`, // Thread name is "Critique"
                    autoArchiveDuration: 1440, // 24 hours (or 60, 4320, 10080)
                    reason: 'Discussion for video submission'
                });
                await thread.send(`Feel free to discuss this edit here!`).catch(err => console.error(`[Discord API] Failed to send message in thread ${thread.id}:`, err));
                console.log(`[Thread] Created thread for original message ${originalMessageForThread.id}: ${thread.name}`);
            } else {
                console.warn(`[Thread] Channel ${message.channel.name} does not support threads or bot lacks permissions for original message.`);
            }
        } catch (threadError) {
            console.error('[Thread Error] Error creating thread on original message:', threadError);
        }

    } else {
        // Case 2: Message has no recognized video link and no video attachment.
        // This includes messages with non-video attachments (images, GIFs) or just plain text.
        // Delete the original message.
        console.log(`[Filtering] Deleting non-video message from ${message.author.tag}: "${message.content}"`);
        try {
            await message.delete();
            console.log(`[Success] Deleted message ${message.id}.`);
        } catch (error) {
            console.error(`[Discord API] Error deleting message ${message.id}:`, error);
        }
    }
}

/**
 * Handles reactions being added to messages.
 * @param {MessageReaction} reaction The Discord message reaction object.
 * @param {User} user The user who added the reaction.
 */
async function handleReactionAdd(reaction, user) {
    // Ignore reactions from the bot itself
    if (user.bot) return;

    // If the message is not fully cached, fetch it to get all its properties
    if (reaction.partial) {
        try {
            await reaction.fetch();
        } catch (error) {
            console.error('[Discord API] Error fetching partial reaction:', error);
            return;
        }
    }

    // --- Handle Delete Emoji ---
    if (reaction.emoji.name === DELETE_EMOJI) {
        const ratingEntry = activeRatings.get(reaction.message.id);
        // Check if the user is the original submitter OR has 'Manage Messages' permission
        const canDelete = ratingEntry && (user.id === ratingEntry.originalAuthorId || reaction.message.member.permissions.has('ManageMessages'));

        if (canDelete) {
            console.log(`[Delete] User ${user.tag} attempting to delete rating message ${reaction.message.id}.`);
            try {
                // Delete the bot's rating message (the reply)
                await reaction.message.delete();
                console.log(`[Success] Deleted bot's rating message ${reaction.message.id}.`);

                // Find and delete the original message that the bot replied to
                if (ratingEntry.originalMessageId) {
                    const originalMessage = await reaction.message.channel.messages.fetch(ratingEntry.originalMessageId).catch(() => null);
                    if (originalMessage && !originalMessage.deleted) {
                        await originalMessage.delete();
                        console.log(`[Success] Deleted original submission message ${originalMessage.id}.`);
                    }
                    // Also delete the associated thread if it exists on the original message
                    if (originalMessage && originalMessage.hasThread) {
                        const thread = originalMessage.thread;
                        if (thread && !thread.deleted) {
                            await thread.delete('Rating message deleted').catch(err => console.error(`[Discord API] Failed to delete thread ${thread.id}:`, err));
                            console.log(`[Success] Deleted thread ${thread.name} associated with original message ${originalMessage.id}.`);
                        }
                    }
                }

                // Delete from Firestore
                await db.collection('ratings').doc(reaction.message.id).delete();
                activeRatings.delete(reaction.message.id); // Remove from in-memory map
                console.log(`[Firestore] Deleted rating data for message ${reaction.message.id}.`);
                console.log(`[Delete] Rating message, original submission, and thread (if any) deleted by ${user.tag}.`);
            } catch (error) {
                console.error(`[Delete Error] Failed to delete rating message or associated content:`, error);
                // Inform the user if deletion failed due to permissions or other issues
                if (reaction.message.channel.isTextBased()) {
                    reaction.message.channel.send(`${user}, I couldn't delete the message or thread. Please check my permissions.`).then(msg => setTimeout(() => msg.delete(), 5000)).catch(() => {});
                }
            }
        } else {
            // Remove the reaction if user doesn't have permission to delete
            console.log(`[Auth] User ${user.tag} tried to delete message ${reaction.message.id} without permission.`);
            await reaction.users.remove(user.id).catch(err => console.error(`[Discord API] Failed to remove unauthorized delete reaction:`, err));
        }
        return; // Stop further processing for delete emoji
    }

    // --- Handle Rating Emojis ---
    const ratingEntry = activeRatings.get(reaction.message.id);
    if (!ratingEntry) {
        // Not a rating message we're tracking, so ignore and remove unknown reactions
        await reaction.users.remove(user.id).catch(err => console.error(`[Discord API] Failed to remove unknown reaction:`, err));
        return;
    }

    // Check if the reaction emoji is one of our valid rating emojis
    const voteValue = RATING_EMOJIS.indexOf(reaction.emoji.name) + 1; // Converts emoji index (0-4) to star value (1-5)
    if (voteValue === 0) { // If indexOf returns -1, voteValue will be 0
        // Not a valid rating emoji, remove it
        await reaction.users.remove(user.id).catch(err => console.error(`[Discord API] Failed to remove invalid rating reaction:`, err));
        return;
    }

    // Prevent user from voting multiple times on the same message
    if (ratingEntry.votes.has(user.id)) {
        console.log(`[Vote] User ${user.tag} already voted on message ${reaction.message.id}. Removing duplicate reaction.`);
        await reaction.users.remove(user.id).catch(err => console.error(`[Discord API] Failed to remove duplicate vote reaction:`, err));
        // Optionally, send a DM to the user or a temporary message in the channel
        // user.send(`You've already voted on this video! Please remove your existing vote to change it.`).catch(() => {});
        return;
    }

    // Record the vote in memory
    ratingEntry.votes.set(user.id, voteValue);
    console.log(`[Vote] ${user.tag} voted ${voteValue} on message ${reaction.message.id}`);

    // Update Firestore
    const docRef = db.collection('ratings').doc(reaction.message.id);
    try {
        await docRef.update({
            // Convert Map to array of objects for Firestore storage
            votes: Array.from(ratingEntry.votes, ([userId, value]) => ({ userId, value }))
        });
        console.log(`[Firestore] Updated votes for message ${reaction.message.id}.`);
    } catch (error) {
        console.error(`[Firestore Error] Failed to update votes for message ${reaction.message.id}:`, error);
        // Revert in-memory vote if Firestore update fails
        ratingEntry.votes.delete(user.id);
    }

    // Update the Discord message embed to reflect the new rating
    await updateRatingMessageEmbed(reaction.message, ratingEntry);
}

/**
 * Handles reactions being removed from messages.
 * @param {MessageReaction} reaction The Discord message reaction object.
 * @param {User} user The user who removed the reaction.
 */
async function handleReactionRemove(reaction, user) {
    if (user.bot) return;

    if (reaction.partial) {
        try {
            await reaction.fetch();
        } catch (error) {
            console.error('[Discord API] Error fetching partial reaction on remove:', error);
            return;
        }
    }

    // Ignore if it's the delete emoji being removed
    if (reaction.emoji.name === DELETE_EMOJI) {
        return;
    }

    const ratingEntry = activeRatings.get(reaction.message.id);
    if (!ratingEntry) {
        return;
    }

    const voteValue = RATING_EMOJIS.indexOf(reaction.emoji.name) + 1;
    if (voteValue === 0) {
        return; // Not a valid rating emoji
    }

    // If the user removed their specific vote, remove it from our records
    if (ratingEntry.votes.has(user.id)) {
        ratingEntry.votes.delete(user.id);
        console.log(`[Vote] ${user.tag} removed their vote on message ${reaction.message.id}`);

        // Update Firestore
        const docRef = db.collection('ratings').doc(reaction.message.id);
        try {
            await docRef.update({
                votes: Array.from(ratingEntry.votes, ([userId, value]) => ({ userId, value }))
            });
            console.log(`[Firestore] Removed vote for message ${reaction.message.id}.`);
        } catch (error) {
            console.error(`[Firestore Error] Failed to remove vote from Firestore for message ${reaction.message.id}:`, error);
            // Revert in-memory removal if Firestore update fails
            ratingEntry.votes.set(user.id, voteValue);
        }

        // Update the Discord message embed
        await updateRatingMessageEmbed(reaction.message, ratingEntry);
    }
}

// --- Discord Event Listeners ---

// Event: When the bot successfully logs in and is ready
client.once('ready', async () => {
    console.log(`[Bot Ready] Logged in as ${client.user.tag}!`);
    console.log('[Bot Ready] Bot is online and ready!');
    await loadAllRatings(); // Load existing ratings from Firestore on startup
});

// Event: When a message is created in any channel
client.on('messageCreate', handleVideoSubmission);

// Event: When a user adds a reaction to a message
client.on('messageReactionAdd', handleReactionAdd);

// Event: When a user removes a reaction from a message
client.on('messageReactionRemove', handleReactionRemove);

// Log in to Discord using the token from our .env file
client.login(process.env.BOT_TOKEN).catch(error => {
    console.error('[Bot Login Error] Failed to log in to Discord:', error);
    process.exit(1); // Exit process if login fails
});
